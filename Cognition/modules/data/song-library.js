// 听辨板块：原创无版权争议中文短歌曲库、实测音频时长与 <timed-text> 关键词高亮定位

export const SONG_GUIDE_ITEMS = [
  { id: 'sg1', text: '先记住顶部常驻的目标关键词' },
  { id: 'sg2', text: '听完一句歌再判断有没有关键词' },
  { id: 'sg3', text: '可语音说有/没有、点头/摇头，或滑镜腿选后单击' },
];

export function findKeywordHighlight(text, keywords) {
  const line = String(text || '');
  const list = Array.isArray(keywords) ? keywords : [];
  let bestStart = -1;
  let bestKeyword = '';

  for (const kw of list) {
    const word = String(kw || '').trim();
    if (!word) continue;
    const idx = line.indexOf(word);
    if (idx >= 0 && (bestStart === -1 || idx < bestStart)) {
      bestStart = idx;
      bestKeyword = word;
    }
  }

  if (bestStart < 0) {
    return {
      hasKeyword: false,
      matchedKeyword: '',
      highlightStart: 0,
      highlightLength: 0,
    };
  }

  return {
    hasKeyword: true,
    matchedKeyword: bestKeyword,
    highlightStart: bestStart,
    highlightLength: bestKeyword.length,
  };
}

function buildSong({ id, title, tier, keywords, rawLines }) {
  const lines = rawLines.map((entry, idx) => {
    const match = findKeywordHighlight(entry.text, keywords);
    return {
      id: `${id}_line_${idx + 1}`,
      lineNumber: idx + 1,
      text: entry.text,
      audioSrc: entry.audioSrc,
      durationMs: entry.durationMs,
      hasKeyword: match.hasKeyword,
      matchedKeyword: match.matchedKeyword,
      highlightStart: match.highlightStart,
      highlightLength: match.highlightLength,
    };
  });

  return {
    id,
    title,
    tier,
    keywords: keywords.slice(),
    keywordsText: keywords.join(' / '),
    lines,
  };
}

export const SONG_LIBRARY = [
  // 入门歌曲：4 句，1 个关键词
  buildSong({
    id: 'song1',
    title: '清晨公园',
    tier: '入门',
    keywords: ['阳光'],
    rawLines: [
      { text: '清晨走进小公园', audioSrc: '/assets/audio/songs/song1_01.wav', durationMs: 2604 },
      { text: '温暖阳光照树梢', audioSrc: '/assets/audio/songs/song1_02.wav', durationMs: 2457 },
      { text: '鸟儿枝头轻轻唱', audioSrc: '/assets/audio/songs/song1_03.wav', durationMs: 2421 },
      { text: '金色阳光满大道', audioSrc: '/assets/audio/songs/song1_04.wav', durationMs: 2456 },
    ],
  }),

  // 短歌：5 句，2 个关键词
  buildSong({
    id: 'song2',
    title: '春日踏青',
    tier: '短歌',
    keywords: ['春风', '花香'],
    rawLines: [
      { text: '三月春风轻轻吹', audioSrc: '/assets/audio/songs/song2_01.wav', durationMs: 2599 },
      { text: '小桥流水绕村旁', audioSrc: '/assets/audio/songs/song2_02.wav', durationMs: 2682 },
      { text: '路边满院飘花香', audioSrc: '/assets/audio/songs/song2_03.wav', durationMs: 2639 },
      { text: '老友相伴笑声朗', audioSrc: '/assets/audio/songs/song2_04.wav', durationMs: 2547 },
      { text: '迎着春风步履轻', audioSrc: '/assets/audio/songs/song2_05.wav', durationMs: 2324 },
    ],
  }),

  // 进阶歌曲：6 句，2 个关键词
  buildSong({
    id: 'song3',
    title: '家常小院',
    tier: '进阶',
    keywords: ['茶香', '明月'],
    rawLines: [
      { text: '傍晚院里泡清茶', audioSrc: '/assets/audio/songs/song3_01.wav', durationMs: 2479 },
      { text: '微风送来阵阵茶香', audioSrc: '/assets/audio/songs/song3_02.wav', durationMs: 2808 },
      { text: '天边升起一轮明月', audioSrc: '/assets/audio/songs/song3_03.wav', durationMs: 2672 },
      { text: '邻里围坐话家常', audioSrc: '/assets/audio/songs/song3_04.wav', durationMs: 2474 },
      { text: '桌上点心甜又软', audioSrc: '/assets/audio/songs/song3_05.wav', durationMs: 2526 },
      { text: '伴着明月心安详', audioSrc: '/assets/audio/songs/song3_06.wav', durationMs: 2535 },
    ],
  }),

  // 长歌曲：7 句，3 个关键词
  buildSong({
    id: 'song4',
    title: '四季安康',
    tier: '长歌',
    keywords: ['春雨', '秋风', '冬雪'],
    rawLines: [
      { text: '细细春雨润青苗', audioSrc: '/assets/audio/songs/song4_01.wav', durationMs: 2570 },
      { text: '夏日荷塘风清凉', audioSrc: '/assets/audio/songs/song4_02.wav', durationMs: 2665 },
      { text: '阵阵秋风吹稻浪', audioSrc: '/assets/audio/songs/song4_03.wav', durationMs: 2423 },
      { text: '丰收果园满筐香', audioSrc: '/assets/audio/songs/song4_04.wav', durationMs: 2441 },
      { text: '皑皑冬雪映红梅', audioSrc: '/assets/audio/songs/song4_05.wav', durationMs: 2405 },
      { text: '岁岁平安身康健', audioSrc: '/assets/audio/songs/song4_06.wav', durationMs: 2671 },
      { text: '期盼春雨又一年', audioSrc: '/assets/audio/songs/song4_07.wav', durationMs: 2570 },
    ],
  }),
];

export function selectSongByRotation(rotationIndex = 0) {
  const safeIndex =
    ((Math.floor(Number(rotationIndex) || 0) % SONG_LIBRARY.length) + SONG_LIBRARY.length) %
    SONG_LIBRARY.length;
  return {
    song: SONG_LIBRARY[safeIndex],
    nextRotationIndex: (safeIndex + 1) % SONG_LIBRARY.length,
  };
}
