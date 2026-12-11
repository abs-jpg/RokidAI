// 记忆板块：购物清单顺序回忆词库、5 轮配置与强制错排生成器

export const GROCERY_VOCABULARY = [
  '牛奶',
  '鸡蛋',
  '苹果',
  '大米',
  '青菜',
  '馒头',
  '食盐',
  '毛巾',
  '香蕉',
  '豆腐',
  '面条',
  '香皂',
  '花生',
  '茶叶',
  '红枣',
  '牙膏',
  '酱油',
  '茄子',
  '白菜',
  '核桃',
];

export const MEMORY_ROUND_CONFIGS = [
  { roundNumber: 1, itemCount: 3, memorizeMs: 8000 },
  { roundNumber: 2, itemCount: 3, memorizeMs: 6000 },
  { roundNumber: 3, itemCount: 4, memorizeMs: 9000 },
  { roundNumber: 4, itemCount: 4, memorizeMs: 7000 },
  { roundNumber: 5, itemCount: 5, memorizeMs: 9500 },
];

export const MEMORY_GUIDE_ITEMS = [
  { id: 'mg1', text: '先按序号记住购物清单内容' },
  { id: 'mg2', text: '清单消失后按原顺序选出商品' },
  { id: 'mg3', text: '前后滑镜腿切换，单击镜腿选入' },
];

export function shuffleArray(items, rng = Math.random) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const safeJ = Math.max(0, Math.min(i, j));
    const tmp = arr[i];
    arr[i] = arr[safeJ];
    arr[safeJ] = tmp;
  }
  return arr;
}

/**
 * Sattolo 错排算法：
 * 对长度 >= 2 的无重复数组生成严格单轮换错排，保证：
 * 1) 零干扰商品（元素集合与原列表完全相同）
 * 2) 每个位置上的元素均不等于原位置元素，必然不同于原顺序
 */
export function createDerangedOptions(items, rng = Math.random) {
  if (!Array.isArray(items)) return [];
  const result = items.slice();
  if (result.length < 2) return result;
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * i);
    const safeJ = Math.max(0, Math.min(i - 1, j));
    const tmp = result[i];
    result[i] = result[safeJ];
    result[safeJ] = tmp;
  }
  return result;
}

export function isMemorySequenceCorrect(expectedItems, pickedItems) {
  if (!Array.isArray(expectedItems) || !Array.isArray(pickedItems)) return false;
  if (expectedItems.length !== pickedItems.length) return false;
  for (let i = 0; i < expectedItems.length; i += 1) {
    if (expectedItems[i] !== pickedItems[i]) return false;
  }
  return true;
}

export function createMemoryRounds(rng = Math.random) {
  // 5 轮总计 3+3+4+4+5 = 19 项，词库 20 项，单局内可做到几乎全不重复。
  const pool = shuffleArray(GROCERY_VOCABULARY, rng);
  let cursor = 0;

  return MEMORY_ROUND_CONFIGS.map((config) => {
    const items = [];
    for (let i = 0; i < config.itemCount; i += 1) {
      if (cursor >= pool.length) {
        cursor = 0;
      }
      const candidate = pool[cursor];
      cursor += 1;
      if (!items.includes(candidate)) {
        items.push(candidate);
      } else {
        const fallback = GROCERY_VOCABULARY.find((word) => !items.includes(word));
        if (fallback) items.push(fallback);
      }
    }

    const options = createDerangedOptions(items, rng);

    return {
      roundNumber: config.roundNumber,
      itemCount: config.itemCount,
      memorizeMs: config.memorizeMs,
      items,
      options,
    };
  });
}
