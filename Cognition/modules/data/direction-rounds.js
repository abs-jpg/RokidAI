// 方向板块：5 轮转向限时配置、姿态判定阈值与平衡指令生成器

export const DIRECTION_TIMEOUTS_MS = [4500, 3800, 3200, 2700, 2200];

export const DIRECTION_SENSOR_CONFIG = {
  frequency: 30,
  calibrateMs: 600,
  minCalibrationFrames: 3,
  startupTimeoutMs: 1800,
  deadzoneDeg: 8,
  triggerDeg: 18,
  holdMs: 120,
  recenterDeg: 8,
  recenterHoldMs: 200,
  maxVisualYawDeg: 32,
  yawSign: 1, // +1 表示向左转头产生正偏航角，真机若方向相反可调为 -1
  pitchDownSign: -1, // 向下点头（绕 +X 负旋转）映射为正值，便于统一阈值判断
};

export const DIRECTION_GUIDE_ITEMS = [
  { id: 'dg1', text: '坐姿平视前方，听向左或向右指令' },
  { id: 'dg2', text: '向指定方向小幅转头，或滑镜腿选方向' },
  { id: 'dg3', text: '随时可滑镜腿选“退出训练”返回' },
];

/**
 * 生成固定 5 轮左右转向指令：
 * 保证 5 轮内“向左转”和“向右转”各自至少出现 2 次，避免单侧重复。
 */
export function createDirectionRounds(rng = Math.random) {
  const extraDirection = rng() < 0.5 ? 'left' : 'right';
  const directions = ['left', 'left', 'right', 'right', extraDirection];

  for (let i = directions.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const safeJ = Math.max(0, Math.min(i, j));
    const tmp = directions[i];
    directions[i] = directions[safeJ];
    directions[safeJ] = tmp;
  }

  return DIRECTION_TIMEOUTS_MS.map((timeoutMs, index) => {
    const direction = directions[index];
    return {
      roundNumber: index + 1,
      direction, // 'left' | 'right'
      label: direction === 'left' ? '向左转' : '向右转',
      arrow: direction === 'left' ? '◀' : '▶',
      timeoutMs,
    };
  });
}
