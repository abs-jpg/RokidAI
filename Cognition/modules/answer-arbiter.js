// 听辨统一答题锁（语音与动作严格互斥）与否定优先词表归一化

const NEGATIVE_TERMS = ['没有啊', '没有', '木有', '不有', '不是', '没', '无'];
const POSITIVE_TERMS = ['有的', '有啊', '是的', '有', '对'];
const CONSERVATIVE_HOMOPHONES = new Set(['又', '油']);

export function cleanTranscript(rawText) {
  return String(rawText || '')
    .normalize('NFKC')
    .trim()
    .replace(/[\s\u200B-\u200D\uFEFF]/g, '')
    .replace(/[，。！？、,.!?；;：:“”"'（）()【】\[\]…—\-·~]/g, '');
}

/**
 * 否定优先的确定性词表归一化（不使用 LLM）：
 * 必须先匹配否定词表，再匹配肯定词表，彻底避免 "没有".includes("有") 误判。
 * 返回：true（有） | false（没有） | null（无关噪音，忽略并继续等待）
 */
export function normalizeYesNo(rawText, { allowHomophones = false } = {}) {
  const text = cleanTranscript(rawText);
  if (!text) return null;

  for (const term of NEGATIVE_TERMS) {
    if (text.includes(term)) {
      return false;
    }
  }

  for (const term of POSITIVE_TERMS) {
    if (text.includes(term)) {
      return true;
    }
  }

  if (allowHomophones && CONSERVATIVE_HOMOPHONES.has(text)) {
    return true;
  }

  return null;
}

/**
 * 统一答题锁：
 * 首个有效答案（语音、点头/摇头或兜底按键）到达立即锁定并同步回调，
 * 后续任意通道迟到事件及超时事件全部丢弃，杜绝双计分与竞态。
 */
export function createAnswerArbiter({ onAccepted } = {}) {
  let locked = false;
  let winner = null;
  let timedOut = false;

  function reset() {
    locked = false;
    winner = null;
    timedOut = false;
  }

  function submit({ answer, source, raw = '' }, now = Date.now()) {
    if (locked) {
      return { accepted: false, reason: 'already-locked', winner };
    }
    if (typeof answer !== 'boolean') {
      return { accepted: false, reason: 'invalid-answer', winner: null };
    }

    locked = true;
    winner = {
      answer,
      source: String(source || 'unknown'),
      raw: String(raw || ''),
      timestamp: now,
    };

    try {
      onAccepted?.(winner);
    } catch (error) {
      console.error('[AnswerArbiter] onAccepted failed:', error);
    }

    return { accepted: true, winner };
  }

  function lockTimeout(now = Date.now()) {
    if (locked) return false;
    locked = true;
    timedOut = true;
    winner = {
      answer: null,
      source: 'timeout',
      raw: '',
      timestamp: now,
    };
    return true;
  }

  return {
    reset,
    submit,
    lockTimeout,
    isLocked: () => locked,
    isTimedOut: () => timedOut,
    getWinner: () => winner,
  };
}
