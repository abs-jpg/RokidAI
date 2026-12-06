// 专注板块：5 轮扑克牌目标追踪静态配置与纯逻辑追踪函数

export const ATTENTION_ROUND_CONFIGS = [
  {
    roundNumber: 1,
    cardCount: 3,
    swapCount: 1,
    swapDurationMs: 1100,
    pauseBetweenSwapsMs: 350,
    cards: [
      { id: 'r1-a', suit: '♠', rank: 'A', label: '黑桃 A' },
      { id: 'r1-b', suit: '◆', rank: '8', label: '方块 8' },
      { id: 'r1-c', suit: '♣', rank: 'K', label: '梅花 K' },
    ],
    // 每条模板给出 [targetInitialSlot, swaps]，确保目标牌参与换位且终态覆盖左/中/右
    templates: [
      { targetSlot: 0, swaps: [[0, 1]] },
      { targetSlot: 1, swaps: [[1, 2]] },
      { targetSlot: 2, swaps: [[1, 2]] },
    ],
  },
  {
    roundNumber: 2,
    cardCount: 3,
    swapCount: 2,
    swapDurationMs: 950,
    pauseBetweenSwapsMs: 320,
    cards: [
      { id: 'r2-a', suit: '♣', rank: '3', label: '梅花 3' },
      { id: 'r2-b', suit: '★', rank: '9', label: '星牌 9' },
      { id: 'r2-c', suit: '◆', rank: 'Q', label: '方块 Q' },
    ],
    templates: [
      { targetSlot: 0, swaps: [[0, 1], [1, 2]] },
      { targetSlot: 2, swaps: [[1, 2], [0, 1]] },
      { targetSlot: 1, swaps: [[0, 1], [1, 2]] },
    ],
  },
  {
    roundNumber: 3,
    cardCount: 3,
    swapCount: 3,
    swapDurationMs: 850,
    pauseBetweenSwapsMs: 280,
    cards: [
      { id: 'r3-a', suit: '◆', rank: '6', label: '方块 6' },
      { id: 'r3-b', suit: '♠', rank: 'J', label: '黑桃 J' },
      { id: 'r3-c', suit: '♣', rank: '2', label: '梅花 2' },
    ],
    // 含 1 次跨位交换 (0↔2) 与 1 次非目标牌干扰交换
    templates: [
      { targetSlot: 0, swaps: [[0, 2], [0, 1], [1, 2]] },
      { targetSlot: 2, swaps: [[0, 2], [1, 2], [0, 1]] },
      { targetSlot: 1, swaps: [[0, 2], [0, 1], [1, 2]] },
    ],
  },
  {
    roundNumber: 4,
    cardCount: 3,
    swapCount: 4,
    swapDurationMs: 750,
    pauseBetweenSwapsMs: 240,
    cards: [
      { id: 'r4-a', suit: '♠', rank: '7', label: '黑桃 7' },
      { id: 'r4-b', suit: '♣', rank: '10', label: '梅花 10' },
      { id: 'r4-c', suit: '◆', rank: 'A', label: '方块 A' },
    ],
    // 目标牌连续移位 + 干扰交换交替
    templates: [
      { targetSlot: 0, swaps: [[0, 1], [0, 2], [1, 2], [0, 1]] },
      { targetSlot: 1, swaps: [[1, 2], [0, 1], [0, 2], [1, 2]] },
      { targetSlot: 2, swaps: [[1, 2], [0, 2], [0, 1], [1, 2]] },
    ],
  },
  {
    roundNumber: 5,
    cardCount: 3,
    swapCount: 5,
    swapDurationMs: 650,
    pauseBetweenSwapsMs: 200,
    cards: [
      { id: 'r5-a', suit: '♣', rank: 'Q', label: '梅花 Q' },
      { id: 'r5-b', suit: '◆', rank: '5', label: '方块 5' },
      { id: 'r5-c', suit: '♠', rank: 'K', label: '黑桃 K' },
    ],
    // 多轮连续交叉换位（含跨位）
    templates: [
      { targetSlot: 0, swaps: [[0, 1], [0, 2], [1, 2], [0, 2], [0, 1]] },
      { targetSlot: 1, swaps: [[0, 1], [1, 2], [0, 2], [0, 1], [1, 2]] },
      { targetSlot: 2, swaps: [[1, 2], [0, 2], [0, 1], [1, 2], [0, 2]] },
    ],
  },
];

export const ATTENTION_GUIDE_ITEMS = [
  { id: 'ag1', text: '记住带★号的目标扑克牌' },
  { id: 'ag2', text: '牌扣盖换位时紧盯它移动' },
  { id: 'ag3', text: '前后滑镜腿选牌，单击镜腿确认' },
];

export function normalizeSwapPair(pair) {
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || a < 0 || b < 0 || a > 2 || b > 2) {
    throw new RangeError(`Invalid swap pair: ${JSON.stringify(pair)}`);
  }
  return a < b ? [a, b] : [b, a];
}

export function applySwap(slots, pair) {
  const [low, high] = normalizeSwapPair(pair);
  const next = slots.slice();
  const temp = next[low];
  next[low] = next[high];
  next[high] = temp;
  return next;
}

export function simulateAttentionRound(initialCards, targetCardId, swaps) {
  let slots = initialCards.map((card) => ({ ...card }));
  for (const pair of swaps) {
    slots = applySwap(slots, pair);
  }
  const targetFinalSlot = slots.findIndex((card) => card.id === targetCardId);
  return {
    finalCards: slots,
    targetFinalSlot,
  };
}

export function getSwapAnimationClass(slotIndex, swapPair) {
  if (!swapPair) return '';
  const [low, high] = normalizeSwapPair(swapPair);
  if (slotIndex === low) {
    if (low === 0 && high === 1) return 'swap-0-to-1-up';
    if (low === 1 && high === 2) return 'swap-1-to-2-up';
    if (low === 0 && high === 2) return 'swap-0-to-2-up';
  }
  if (slotIndex === high) {
    if (low === 0 && high === 1) return 'swap-1-to-0-down';
    if (low === 1 && high === 2) return 'swap-2-to-1-down';
    if (low === 0 && high === 2) return 'swap-2-to-0-down';
  }
  return '';
}

export function createAttentionRounds(rng = Math.random) {
  return ATTENTION_ROUND_CONFIGS.map((config) => {
    const rawIndex = Math.floor(rng() * config.templates.length);
    const tplIndex = Math.max(0, Math.min(config.templates.length - 1, rawIndex));
    const template = config.templates[tplIndex];
    const cards = config.cards.map((card) => ({ ...card }));
    const targetCardId = cards[template.targetSlot].id;
    const swaps = template.swaps.map((pair) => normalizeSwapPair(pair));
    const simulated = simulateAttentionRound(cards, targetCardId, swaps);

    return {
      roundNumber: config.roundNumber,
      swapCount: config.swapCount,
      swapDurationMs: config.swapDurationMs,
      pauseBetweenSwapsMs: config.pauseBetweenSwapsMs,
      cards,
      targetCardId,
      targetLabel: cards[template.targetSlot].label,
      swaps,
      expectedFinalSlot: simulated.targetFinalSlot,
    };
  });
}
