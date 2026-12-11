export const songs = []

export function getSongById(id) {
  return songs.find(song => song.id === id)
}

export function getRefNoteAt(refNotes, timeMs) {
  return refNotes.find(note => note.startMs <= timeMs && timeMs < note.endMs)
}

export function getLyricAt(lyrics, timeMs) {
  return lyrics.find(line => line.startMs <= timeMs && timeMs < line.endMs)
}
