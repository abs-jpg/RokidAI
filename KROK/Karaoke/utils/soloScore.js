import { calcAccuracyScore, calcVocalCompleteness, encodePitchTrack } from './pitchEngine.js'
import { getGrade, buildPracticeFeedback, calcLyricLengthCompleteness } from './scoreEngine.js'

export const LAST_RECORDING_KEY = 'karaoke_last_recording'

export function calculateSoloScore(song, recording) {
  const { pitchTrack } = recording
  const recognizedText = recording.recognizedText || ''
  const scoringVersion = recording.scoringVersion ?? 1
  const chartVersion = recording.chartVersion ?? song.chartVersion
  const completed = recording.completed === true
  const hasRefNotes = Array.isArray(song.refNotes) && song.refNotes.length > 0
  const lyrics = song.lyrics || []
  const result = hasRefNotes ? calcAccuracyScore(pitchTrack, song.refNotes, scoringVersion) : null
  const accuracy = result?.accuracy ?? 0
  const completeness = scoringVersion >= 4
    ? calcLyricLengthCompleteness(recognizedText, lyrics.map(line => line.text || '').join(''))
    : result ? (result.completeness ?? result.coverage) : calcVocalCompleteness(pitchTrack, lyrics)
  const score = hasRefNotes
    ? (scoringVersion >= 4 ? Math.round(completeness * 0.8 + accuracy * 0.2) : result.score)
    : completeness
  const { grade, label } = getGrade(score)
  const feedback = buildPracticeFeedback({
    lyrics, recognizedText, completed,
    sungUntilMs: recording.sungUntilMs ?? pitchTrack[pitchTrack.length - 1]?.timeMs,
    hasRefNotes, pitchProfile: result?.pitchProfile
  })
  return {
    view: { songName: song.name, totalScore: score, grade, gradeLabel: label, feedback },
    upload: {
      attemptId: recording.attemptId, songId: song.id, songName: song.name, chartVersion,
      scoringVersion, completed, score, accuracy, coverage: completeness, recognizedText
    },
    samples: encodePitchTrack(pitchTrack)
  }
}
