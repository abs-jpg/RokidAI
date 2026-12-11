const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')

async function main() {
  const { MistakeJournal, scoreMistakeLines, saveMistakeAttempt, listMistakeAttempts, readMistakeAttempt } =
    await import('../utils/mistakeBook.js')
  const song = {
    id: 'shared-song', name: '同一首歌', category: '中文', durationMs: 4000,
    lyrics: ['回到家', '不要害怕', '回到家', '明天见'].map((text, index) => ({
      text, startMs: index * 1000, endMs: (index + 1) * 1000
    })),
    refNotes: [{ startMs: 1000, endMs: 3000, midi: 69 }]
  }
  const pitchTrack = [71, 57, 69].flatMap((midi, index) => Array.from({ length: 25 }, (_, frame) => ({
    timeMs: (index + 1) * 1000 + 20 + frame * 40, midi, voiceActive: true
  })))
  const recognizedText = '不要害怕，回到家，明天件'
  const lines = scoreMistakeLines(song, pitchTrack, recognizedText)
  assert.deepEqual(lines.map(line => line.lyricMatch), [null, 100, 100, 67], '同一句反复出现时应按歌词顺序和发声归属')
  assert.deepEqual(lines.map(line => line.pitchMatch), [null, 90, 100, null], '逐句使用实际音高和对应参考音符')
  assert.deepEqual(scoreMistakeLines(song, pitchTrack, '').map(line => line.pitchMatch), [null, 90, 100, null])
  assert.deepEqual(lines[1].pitchDeviation, { high: 2, low: 0 })
  assert.deepEqual(lines[2].pitchDeviation, { high: 0, low: 0 }, '逐句偏差沿用八度对齐后的音高')
  assert.equal(lines[3].pitchState, 'no-reference')
  const mixedPitch = pitchTrack.map(frame => frame.timeMs >= 1000 && frame.timeMs < 1480
    ? { ...frame, midi: 67.5 } : frame)
  assert.deepEqual(scoreMistakeLines(song, mixedPitch, recognizedText)[1].pitchDeviation, { high: 2, low: 1.5 })

  const bookScript = readFileSync(join(__dirname, '../pages/mistake-book/book.ink'), 'utf8')
    .match(/<script setup>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*$/gm, '').replace('export default', 'book =')
  const formatPitch = vm.runInNewContext(bookScript + '\n;pitchDetail')
  const sparseLow = scoreMistakeLines(song, [{ timeMs: 1020, midi: 68 }])[1]
  const sparseHigh = scoreMistakeLines(song, [{ timeMs: 1020, midi: 70.5 }])[1]
  const closePitch = scoreMistakeLines(song, [{ timeMs: 1020, midi: 69.2 }])[1]
  assert.equal(sparseLow.pitchMatch, null, '零星音高不计作整句音准百分比')
  assert.equal(formatPitch(sparseLow), '样本较少 · 平均偏低 1 半音')
  assert.equal(formatPitch(sparseHigh), '样本较少 · 平均偏高 1.5 半音')
  assert.equal(formatPitch(closePitch), '样本较少 · 音高接近参考旋律')

  const delayedReference = { ...song, refNotes: [{ startMs: 1300, endMs: 1700, midi: 69 }] }
  const earlyVoice = scoreMistakeLines(delayedReference, [{ timeMs: 1220, midi: 71 }])[1]
  const lateVoice = scoreMistakeLines(delayedReference, [{ timeMs: 1820, midi: 68 }])[1]
  assert.equal(earlyVoice.pitchMatch, null, '相邻音符估算不影响参考音符内的正式评分')
  assert.equal(formatPitch(earlyVoice), '按相邻音符估算 · 平均偏高 2 半音')
  assert.equal(formatPitch(lateVoice), '按相邻音符估算 · 平均偏低 1 半音')
  assert.equal(formatPitch(scoreMistakeLines(delayedReference, [{ timeMs: 1020, midi: 71 }])[1]), '测到音高，未对上参考音符')
  assert.equal(formatPitch(scoreMistakeLines(song, [{ timeMs: 1020, voiceActive: true, midi: null }])[1]), '检测到发声，未测到音高')
  assert.equal(formatPitch(scoreMistakeLines(song, [])[1]), '未检测到发声')
  assert.equal(formatPitch(lines[3]), '本句无参考音高')
  assert.equal(formatPitch({ pitchState: 'insufficient', pitchDeviation: null }), '未留存可比较的音高')

  const writes = new Map()
  const storage = {
    getStorageSync: key => writes.get(key),
    getStorage({ key, success, fail }) {
      if (writes.has(key)) success({ data: structuredClone(writes.get(key)) })
      else fail({ errMsg: 'getStorage:fail data not found' })
    },
    setStorage({ key, data, success }) { writes.set(key, structuredClone(data)); success() },
    removeStorage({ key }) { writes.delete(key) }
  }
  const snapshot = { id: 'take+1', songId: song.id, songName: song.name, mode: 'guide', lines }
  await Promise.all([
    saveMistakeAttempt(storage, snapshot),
    saveMistakeAttempt(storage, snapshot),
    saveMistakeAttempt(storage, { ...snapshot, id: 'other-song', songId: 'another-song', mode: 'instrumental' }),
    saveMistakeAttempt(storage, { ...snapshot, id: 'take2', mode: 'instrumental' })
  ])
  assert.deepEqual(listMistakeAttempts(storage).map(({ id, number, mode }) => [id, number, mode]), [
    ['take2', 2, 'instrumental'], ['other-song', 1, 'instrumental'], ['take+1', 1, 'guide']
  ])
  assert.deepEqual(readMistakeAttempt(storage, 'take+1').lines, lines, '后续演唱不能覆盖之前的逐句成绩')
  const refusingIndex = {
    ...storage,
    setStorage(options) {
      if (Array.isArray(options.data)) options.fail(new Error('本机存储已满'))
      else storage.setStorage(options)
    }
  }
  await assert.rejects(saveMistakeAttempt(refusingIndex, { ...snapshot, id: 'unsaved' }), /存储已满/)
  assert.equal(readMistakeAttempt(storage, 'unsaved'), null)

  const journal = new MistakeJournal(storage, song, 'guide', 'partial')
  journal.capture(700, [], '')
  assert.equal(readMistakeAttempt(storage, 'partial'), null, '首句结束前不创建历史')
  journal.capture(2000, pitchTrack.filter(frame => frame.timeMs < 2000), '')
  await new Promise(setImmediate)
  assert.equal(writes.get('karaoke_mistake_book_v1:partial').lines.length, 2, '演唱中已分别保存已完成的句子')
  assert.equal(writes.get('karaoke_mistake_book_v1:partial').lines[1].lyricMatch, null)
  journal.capture(2400, pitchTrack.filter(frame => frame.timeMs < 2400), '不要害怕，回到家', { ending: true })
  await new Promise(setImmediate)
  const partial = writes.get('karaoke_mistake_book_v1:partial')
  assert.deepEqual(partial.lines.map(line => line.index), [0, 1, 2], '保留退出时唱到的句子')
  assert.equal(partial.lines[1].lyricMatch, 100, '迟到的识别结果可以更新之前的逐句成绩')
  assert.equal(partial.number, 3)
  assert.equal(listMistakeAttempts(storage).filter(attempt => attempt.id === 'partial').length, 1)
  console.log('PASS  逐句评分、演唱中写入、本次更新去重、途中退出、存储失败回滚')

  const catalog = JSON.parse(readFileSync(join(__dirname, '../../karaoke-server/catalog-extra.json'), 'utf8'))
  const nightDancer = (catalog.songs || catalog).find(song => song.id === 'night-dancer')
  const { notes: refNotes } = JSON.parse(readFileSync(join(__dirname, '../../karaoke-server/melodies/night-dancer.json'), 'utf8'))
  const { PITCH_STEP_MS } = await import('../utils/pitchEngine.js')
  const fullTrack = []
  for (let timeMs = PITCH_STEP_MS / 2; timeMs < nightDancer.durationMs; timeMs += PITCH_STEP_MS) {
    const note = refNotes.find(item => item.startMs <= timeMs && timeMs < item.endMs)
    fullTrack.push({ timeMs, midi: note?.midi ?? null, voiceActive: Boolean(note) })
  }
  const fullSong = { ...nightDancer, refNotes }
  const fullText = fullSong.lyrics.map(line => line.text).join(' ')
  const fullScore = scoreMistakeLines(fullSong, fullTrack, fullText)
  assert.equal(fullScore.length, fullSong.lyrics.length)
  const longJournal = new MistakeJournal(storage, fullSong, 'instrumental', 'long-song')
  const clock = Object.getOwnPropertyDescriptor(globalThis, 'performance')
  let now = 0
  try {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => (now += 6) } })
    longJournal.capture(99000, fullTrack.filter(frame => frame.timeMs < 99000), fullText.slice(0, 234))
    const pending = longJournal.attempt.scoring
    assert.ok(pending, '达到时间预算时让出线程')
    longJournal.capture(fullSong.durationMs, fullTrack, fullText, { ending: true, completed: true })
    assert.equal(longJournal.attempt.scoring, pending, '计算繁忙时保留最新进度')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(longJournal.attempt.scoring, pending, '分批计算期间仍可执行其他事件')
    await pending
    assert.deepEqual(longJournal.attempt.lines, fullScore, '分批计算与完整逐句评分一致')
  } finally {
    Object.defineProperty(globalThis, 'performance', clock)
  }
  console.log(`PASS  NIGHT DANCER 全曲谱面、${fullSong.lyrics.length} 句歌词及 ${fullTrack.length} 帧模拟音高的结算`)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
