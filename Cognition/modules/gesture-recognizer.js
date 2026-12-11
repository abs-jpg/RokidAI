// 点头/摇头双轴互斥识别状态机与基于相对四元数的轻量化头姿采集会话

import { createOrientationSession } from './orientation-controller.js';

export const DEFAULT_GESTURE_CONFIG = {
  // 点头（有）：|deltaYaw| < 12° 轴向互斥，俯仰向下 >= 12° 后回升至 <= 6°
  nodTriggerPitchDeg: 12,
  nodReturnPitchDeg: 6,
  nodMaxYawDeg: 12,
  nodWindowMs: 1500,

  // 摇头（没有）：|deltaPitch| < 12° 轴向互斥，1.6s 内完成任意方向先行的左↔右双向交替（单边 >= 14°）
  shakeTriggerYawDeg: 14,
  shakeMaxPitchDeg: 12,
  shakeWindowMs: 1600,

  // 每句进入答题窗时短时采样当前舒适头姿作为基准 q0
  calibrateMs: 220,
  minCalibrationFrames: 2,
  startupTimeoutMs: 1500,
  frequency: 30,
};

/**
 * 纯状态机：输入相对偏航角 deltaYawDeg 与向下俯仰角 deltaPitchDownDeg，
 * 识别单次轻幅度点头（answer: true）或双向交替摇头（answer: false）。
 */
export function createGestureStateMachine(overrides = {}) {
  const cfg = { ...DEFAULT_GESTURE_CONFIG, ...overrides };

  let locked = false;
  let nodDownAtMs = null;
  let shakeFirstDir = null; // 'left' | 'right' | null
  let shakeFirstAtMs = null;

  function reset() {
    locked = false;
    nodDownAtMs = null;
    shakeFirstDir = null;
    shakeFirstAtMs = null;
  }

  function update({ deltaYawDeg = 0, deltaPitchDownDeg = 0, timestampMs = 0 }) {
    if (locked) {
      return { triggered: false, gesture: null, answer: null };
    }

    const absYaw = Math.abs(deltaYawDeg);
    const absPitch = Math.abs(deltaPitchDownDeg);

    // 1. 轴向互斥保护：当另一轴大幅偏转时，立刻重置对应候选，防止复合动作误判
    if (absYaw >= cfg.nodMaxYawDeg) {
      nodDownAtMs = null;
    }
    if (absPitch >= cfg.shakeMaxPitchDeg) {
      shakeFirstDir = null;
      shakeFirstAtMs = null;
    }

    // 2. 点头检测（向下超过阈值 -> 回升至回中阈值内）
    if (absYaw < cfg.nodMaxYawDeg) {
      if (nodDownAtMs !== null && timestampMs - nodDownAtMs > cfg.nodWindowMs) {
        nodDownAtMs = null;
      }
      if (nodDownAtMs === null) {
        if (deltaPitchDownDeg >= cfg.nodTriggerPitchDeg) {
          nodDownAtMs = timestampMs;
        }
      } else if (deltaPitchDownDeg <= cfg.nodReturnPitchDeg) {
        locked = true;
        return {
          triggered: true,
          gesture: 'nod',
          answer: true,
        };
      }
    }

    // 3. 摇头检测（任意方向先行的双向交替：左→右 或 右→左）
    if (absPitch < cfg.shakeMaxPitchDeg) {
      if (shakeFirstAtMs !== null && timestampMs - shakeFirstAtMs > cfg.shakeWindowMs) {
        shakeFirstDir = null;
        shakeFirstAtMs = null;
      }

      const yawSide =
        deltaYawDeg >= cfg.shakeTriggerYawDeg
          ? 'left'
          : deltaYawDeg <= -cfg.shakeTriggerYawDeg
            ? 'right'
            : null;

      if (yawSide) {
        if (shakeFirstDir === null) {
          shakeFirstDir = yawSide;
          shakeFirstAtMs = timestampMs;
        } else if (yawSide !== shakeFirstDir) {
          locked = true;
          return {
            triggered: true,
            gesture: 'shake',
            answer: false,
          };
        }
      }
    }

    return { triggered: false, gesture: null, answer: null };
  }

  return {
    reset,
    update,
    isLocked: () => locked,
  };
}

/**
 * 听辨页专用头部动作会话：
 * 不调用 enableWorldAwareness()，复用 AbsoluteOrientationSensor 相对四元数解算，
 * 避免与系统 onHeadGesture 冲突。
 */
export function createHeadGestureSession(
  { config = {}, onReady, onGesture, onUnavailable } = {},
  env = globalThis
) {
  const cfg = { ...DEFAULT_GESTURE_CONFIG, ...config };
  const stateMachine = createGestureStateMachine(cfg);
  let active = false;
  let orientation = null;

  function stop() {
    active = false;
    stateMachine.reset();
    if (orientation) {
      orientation.stop();
      orientation = null;
    }
  }

  function start() {
    stop();
    active = true;
    stateMachine.reset();

    orientation = createOrientationSession(
      {
        config: {
          frequency: cfg.frequency,
          calibrateMs: cfg.calibrateMs,
          minCalibrationFrames: cfg.minCalibrationFrames,
          startupTimeoutMs: cfg.startupTimeoutMs,
        },
        onCalibrated: (info) => {
          if (!active) return;
          stateMachine.reset();
          onReady?.(info);
        },
        onReading: (reading) => {
          if (!active) return;
          const result = stateMachine.update({
            deltaYawDeg: reading.deltaYawDeg,
            deltaPitchDownDeg: reading.deltaPitchDownDeg,
            timestampMs: reading.timestampMs,
          });
          if (result.triggered) {
            stop();
            onGesture?.(result);
          }
        },
        onUnavailable: (reason) => {
          if (!active) return;
          stop();
          onUnavailable?.(reason);
        },
      },
      env
    );

    orientation.start();
  }

  return {
    start,
    stop,
    isActive: () => active,
  };
}
