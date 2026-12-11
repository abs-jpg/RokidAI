export function computeAccuracyPercent(correctCount, totalCount) {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return 0;
  const safeCorrect = Math.max(0, Math.min(correctCount, totalCount));
  return Math.round((safeCorrect / totalCount) * 100);
}

export function createTrainingSession({
  gameId,
  totalCount,
  initialPhase = 'intro',
}) {
  const safeTotal = Math.max(1, Math.floor(Number(totalCount) || 1));
  const state = {
    gameId: String(gameId || ''),
    phase: initialPhase,
    roundIndex: 0,
    totalCount: safeTotal,
    correctCount: 0,
    answeredCount: 0,
    accuracyPercent: 0,
  };

  function getSnapshot() {
    return {
      gameId: state.gameId,
      phase: state.phase,
      roundIndex: state.roundIndex,
      totalCount: state.totalCount,
      correctCount: state.correctCount,
      answeredCount: state.answeredCount,
      accuracyPercent: state.accuracyPercent,
    };
  }

  function setPhase(phase) {
    state.phase = String(phase || 'intro');
    return getSnapshot();
  }

  function recordAnswer(isCorrect) {
    if (state.answeredCount >= state.totalCount) {
      return getSnapshot();
    }
    state.answeredCount += 1;
    if (isCorrect) {
      state.correctCount += 1;
    }
    state.accuracyPercent = computeAccuracyPercent(state.correctCount, state.totalCount);
    return getSnapshot();
  }

  function advanceRound() {
    const nextIndex = state.roundIndex + 1;
    if (nextIndex >= state.totalCount) {
      state.phase = 'result';
      return { done: true, snapshot: getSnapshot() };
    }
    state.roundIndex = nextIndex;
    return { done: false, snapshot: getSnapshot() };
  }

  function reset(nextTotalCount = state.totalCount, nextPhase = 'intro') {
    state.totalCount = Math.max(1, Math.floor(Number(nextTotalCount) || 1));
    state.phase = nextPhase;
    state.roundIndex = 0;
    state.correctCount = 0;
    state.answeredCount = 0;
    state.accuracyPercent = 0;
    return getSnapshot();
  }

  return {
    getSnapshot,
    setPhase,
    recordAnswer,
    advanceRound,
    reset,
  };
}
