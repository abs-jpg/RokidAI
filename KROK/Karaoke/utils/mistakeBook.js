import { alignPhraseMidi, normalizePhraseText, phraseLines, phraseNotes, scorePhrase } from './phrasePractice.js'
import { readStorage, writeStorage } from './asyncStorage.js'
import { calcAccuracyScore, PITCH_STEP_MS } from './pitchEngine.js'

export const MISTAKE_BOOK_URL = '/pages/mistake-book/book'
const INDEX_KEY = 'karaoke_mistake_book_v1'
const ATTEMPT_PREFIX = INDEX_KEY + ':'
const ASYNC_ONLY = { allowSync: false }
const PITCH_TIMING_TOLERANCE_MS = 3 * PITCH_STEP_MS
const ALIGNMENT_CHUNK_CELLS = 2048
const SCORING_SLICE_MS = 5
const pendingAttempts = new Map()
let pendingSave = Promise.resolve()

function* alignRecognition(lines, voice, transcript, category) {
  const recognized = lines.map(() => [])
  const heard = Array.from(normalizePhraseText(transcript, category))
  if (!heard.length) return recognized.map(() => '')

  const targets = lines.flatMap((line, index) =>
    Array.from(normalizePhraseText(line.text, category), character => ({ character, index })))
  if (!targets.length) return recognized.map(() => '')

  // ASR can report multiple lines in one result and can arrive after the lyric changes.
  // Align the final transcript once, using voiced frames to favor sung lines when lyrics repeat.
  const width = heard.length + 1
  const directions = new Uint8Array(targets.length * width)
  const gapCost = 2
  const diagonal = 0, omit = 1, insert = 2
  let previous = new Uint32Array(width)
  let current = new Uint32Array(width)
  let remaining = ALIGNMENT_CHUNK_CELLS
  for (let j = 1; j < width; j++) previous[j] = j * gapCost
  for (let i = 0; i < targets.length; i++) {
    current[0] = (i + 1) * gapCost
    const { character, index } = targets[i]
    const matchCost = voice[index] ? 0 : 1
    for (let j = 1; j < width; j++) {
      let cost = previous[j - 1] + (character === heard[j - 1] ? matchCost : 3)
      let direction = diagonal
      const omitted = previous[j] + gapCost
      const inserted = current[j - 1] + gapCost
      if (inserted < cost) {
        cost = inserted
        direction = insert
      }
      if (omitted <= cost) {
        cost = omitted
        direction = omit
      }
      current[j] = cost
      directions[i * width + j] = direction
      if (--remaining === 0) {
        remaining = ALIGNMENT_CHUNK_CELLS
        yield
      }
    }
    const reusable = previous
    previous = current
    current = reusable
  }

  let i = targets.length
  let j = heard.length
  while (j > 0) {
    const target = targets[Math.max(0, i - 1)]
    const direction = i ? directions[(i - 1) * width + j] : insert
    if (direction !== omit) recognized[target.index].push(heard[--j])
    if (direction !== insert) i--
  }
  return recognized.map(characters => characters.reverse().join(''))
}

function estimateNearbyPitchDeviation(frames, notes) {
  const aligned = []
  for (const frame of frames) {
    if (!Number.isFinite(frame.midi)) continue
    let closest
    let distance = PITCH_TIMING_TOLERANCE_MS
    for (const note of notes) {
      const gap = Math.max(note.startMs - frame.timeMs, frame.timeMs - note.endMs, 0)
      if (gap > distance || (closest && gap === distance)) continue
      closest = note
      distance = gap
    }
    if (!closest) continue
    // Compare against the nearby note without counting these frames toward the scored coverage.
    const lastMs = closest.endMs - Math.min(1, (closest.endMs - closest.startMs) / 2)
    const timeMs = Math.max(closest.startMs, Math.min(lastMs, frame.timeMs))
    aligned.push({ ...frame, timeMs, midi: alignPhraseMidi(frame.midi, closest.midi) })
  }
  if (!aligned.length) return null
  const { pitchProfile } = calcAccuracyScore(aligned, notes)
  if (!pitchProfile.pitchedFrames) return null
  return { high: pitchProfile.averageHighDifference, low: pitchProfile.averageLowDifference }
}

function* scoreMistakeLinesInChunks(song, pitchTrack, transcript, lines) {
  const notes = []
  const lineFrames = []
  let first = 0
  for (const line of lines) {
    const referenceNotes = phraseNotes(song, line)
    notes.push(referenceNotes)
    while (first < pitchTrack.length && pitchTrack[first].timeMs < line.startMs) first++
    const frames = []
    for (let i = first; i < pitchTrack.length && pitchTrack[i].timeMs < line.endMs; i++) {
      const frame = pitchTrack[i]
      const reference = referenceNotes.find(note => note.startMs <= frame.timeMs && frame.timeMs < note.endMs)?.midi
      frames.push({ ...frame, midi: alignPhraseMidi(frame.midi, reference) })
    }
    lineFrames.push(frames)
    yield
  }
  const voice = lineFrames.map(frames => frames.filter(frame => frame.voiceActive || Number.isFinite(frame.midi)).length >= 3)
  const recognition = yield* alignRecognition(lines, voice, transcript, song.category)
  const scored = []
  for (const [index, line] of lines.entries()) {
    const reference = notes[index]
    const frames = lineFrames[index]
    const score = scorePhrase(
      line, reference, frames, { text: recognition[index] }, song.category
    )
    const { lyricMatch, pitchMatch } = score
    let { pitchState, pitchDeviation } = score
    if (reference.length) {
      if (pitchDeviation) {
        pitchState = pitchMatch == null ? 'insufficient' : 'matched'
      } else {
        pitchDeviation = estimateNearbyPitchDeviation(frames, reference)
        if (pitchDeviation) pitchState = 'estimated'
        else if (frames.some(frame => Number.isFinite(frame.midi))) pitchState = 'unpaired'
        else pitchState = score.voiced ? 'no-pitch' : 'no-voice'
      }
    }
    scored.push({ index, text: line.text, startMs: line.startMs, lyricMatch, pitchMatch, pitchState, pitchDeviation })
    yield
  }
  return scored
}

export function scoreMistakeLines(song, pitchTrack, transcript = '', lines = phraseLines(song)) {
  const chunks = scoreMistakeLinesInChunks(song, pitchTrack, transcript, lines)
  let result = chunks.next()
  while (!result.done) result = chunks.next()
  return result.value
}

export function listMistakeAttempts(storage) {
  let stored
  try { stored = storage.getStorageSync(INDEX_KEY) }
  catch (error) { if (!pendingAttempts.size) throw error }
  const attempts = Array.isArray(stored) ? stored : []
  const ids = new Set(attempts.map(attempt => attempt.id))
  const pending = [...pendingAttempts.values()].filter(attempt => !ids.has(attempt.id)).reverse()
  return [...pending, ...attempts]
}

export function readMistakeAttempt(storage, id) {
  return pendingAttempts.get(id) || storage.getStorageSync(ATTEMPT_PREFIX + id) || null
}

export function saveMistakeAttempt(storage, { id, songId, songName, mode, lines, number }) {
  const save = pendingSave.then(async () => {
    let attempts
    if (!number) {
      const stored = await readStorage(storage, INDEX_KEY, ASYNC_ONLY)
      const records = Array.isArray(stored) ? stored : []
      number = records.find(attempt => attempt.id === id)?.number
      if (!number) {
        attempts = records
        number = (records.find(attempt => attempt.songId === songId)?.number || 0) + 1
      }
    }
    const summary = { id, songId, songName, mode, number }
    const attemptKey = ATTEMPT_PREFIX + id
    await writeStorage(storage, attemptKey, { ...summary, lines }, ASYNC_ONLY)
    if (attempts) {
      try {
        await writeStorage(storage, INDEX_KEY, [summary, ...attempts], ASYNC_ONLY)
      } catch (error) {
        try { storage.removeStorage?.({ key: attemptKey }) } catch { /* Keep the original storage error. */ }
        throw error
      }
    }
    return summary
  })
  pendingSave = save.catch(() => {})
  return save
}

export class MistakeJournal {
  constructor(storage, song, mode, id) {
    this.storage = storage
    this.song = song
    this.lyrics = phraseLines(song)
    this.attempt = { id, songId: song.id, songName: song.name, mode, lines: [] }
  }

  capture(elapsedMs, frames, transcript, { ending = false, completed = false } = {}) {
    if (this.closed) return
    this.closed = ending
    let count = this.requestedLineCount ?? this.attempt.lines.length
    while (count < this.lyrics.length && (completed || this.lyrics[count].endMs <= elapsedMs)) count++
    const active = this.lyrics[count]
    const reachedActive = active && active.startMs < elapsedMs
    const recordedCount = count + (ending && reachedActive ? 1 : 0)
    if (!recordedCount) return
    if (recordedCount === this.requestedLineCount && (!ending || transcript === this.transcript)) {
      if (ending && pendingAttempts.has(this.attempt.id) && !this.attempt.scoring && !this.saving) this.persist()
      return
    }

    this.transcript = transcript
    this.requestedLineCount = recordedCount
    this.pendingScore = {
      frames: frames.slice(),
      transcript,
      context: this.lyrics.slice(0, count + Number(Boolean(reachedActive))),
      recordedCount
    }
    pendingAttempts.set(this.attempt.id, this.attempt)
    if (!this.attempt.scoring) {
      let done
      this.attempt.scoring = new Promise(resolve => { done = resolve })
      this.scoreNext(done)
    }
  }

  scoreNext(done) {
    const job = this.pendingScore
    this.pendingScore = null
    const chunks = scoreMistakeLinesInChunks(this.song, job.frames, job.transcript, job.context)
    const advance = () => {
      try {
        const deadline = performance.now() + SCORING_SLICE_MS
        let result = chunks.next()
        while (!result.done && performance.now() < deadline) result = chunks.next()
        if (!result.done) {
          setTimeout(advance, 0)
          return
        }
        this.attempt.lines = result.value.slice(0, job.recordedCount)
        if (!this.saving) this.persist()
      } catch (error) {
        console.error('生成逐句成绩失败', error)
      }
      if (this.pendingScore) setTimeout(() => this.scoreNext(done), 0)
      else {
        delete this.attempt.scoring
        done()
      }
    }
    advance()
  }

  async persist() {
    this.saving = true
    const { attempt } = this
    try {
      for (;;) {
        const lines = attempt.lines
        const saved = await saveMistakeAttempt(this.storage, attempt)
        attempt.number = saved.number
        if (lines === attempt.lines) break
      }
      if (!attempt.scoring && pendingAttempts.get(attempt.id) === attempt) pendingAttempts.delete(attempt.id)
    } catch (error) {
      console.error('保存逐句成绩失败', error)
    } finally {
      this.saving = false
    }
  }
}

export function findMistakeLine(lines, savedLine) {
  let index = -1
  let distance = Infinity
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const offset = Math.abs(line.startMs - savedLine.startMs)
    if (line.text !== savedLine.text || offset >= distance) continue
    index = i
    distance = offset
  }
  return index
}
