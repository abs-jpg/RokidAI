// 姿态传感器四元数相对角解算、中立位校准、方向判定与 Gyroscope 降级控制器

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

export const DEFAULT_ORIENTATION_CONFIG = {
  frequency: 30,
  calibrateMs: 600,
  minCalibrationFrames: 3,
  startupTimeoutMs: 1800,
  deadzoneDeg: 8,
  triggerDeg: 18,
  holdMs: 120,
  recenterDeg: 8,
  recenterHoldMs: 200,
  yawSign: 1,
  pitchDownSign: -1,
  gyroClampDeg: 60,
  gyroYawAxis: 'y',
  gyroPitchAxis: 'x',
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function isValidQuaternion(q) {
  return (
    Array.isArray(q) &&
    q.length === 4 &&
    q.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function normalizeQuaternion(q) {
  if (!isValidQuaternion(q)) return [0, 0, 0, 1];
  const [x, y, z, w] = q;
  const norm = Math.hypot(x, y, z, w);
  if (norm < 1e-12) return [0, 0, 0, 1];
  return [x / norm, y / norm, z / norm, w / norm];
}

export function invertQuaternion(q) {
  const [x, y, z, w] = normalizeQuaternion(q);
  return [-x, -y, -z, w];
}

export function multiplyQuaternions(a, b) {
  const [ax, ay, az, aw] = normalizeQuaternion(a);
  const [bx, by, bz, bw] = normalizeQuaternion(b);
  return normalizeQuaternion([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function quaternionFromAxisAngle(axis, angleDeg) {
  const [ax, ay, az] = axis;
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-12) return [0, 0, 0, 1];
  const halfRad = (angleDeg * DEG_TO_RAD) / 2;
  const s = Math.sin(halfRad) / len;
  return normalizeQuaternion([ax * s, ay * s, az * s, Math.cos(halfRad)]);
}

export function rotateVectorByQuaternion(q, vec) {
  const qn = normalizeQuaternion(q);
  const vq = [vec[0], vec[1], vec[2], 0];
  const qInv = invertQuaternion(qn);
  // q * v * q^-1（不归一化中间结果，保持向量长度）
  const [ax, ay, az, aw] = qn;
  const [bx, by, bz, bw] = vq;
  const tx = aw * bx + ay * bz - az * by;
  const ty = aw * by - ax * bz + az * bx;
  const tz = aw * bz + ax * by - ay * bx;
  const tw = -ax * bx - ay * by - az * bz;

  const [cx, cy, cz, cw] = qInv;
  return [
    tw * cx + tx * cw + ty * cz - tz * cy,
    tw * cy - tx * cz + ty * cw + tz * cx,
    tw * cz + tx * cy - ty * cx + tz * cw,
  ];
}

/**
 * 半球对齐后的多帧单位四元数平均（避免 q 与 -q 直接相加抵消）
 */
export function averageQuaternions(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return [0, 0, 0, 1];
  const valid = samples.filter(isValidQuaternion).map(normalizeQuaternion);
  if (valid.length === 0) return [0, 0, 0, 1];

  const ref = valid[0];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let sw = 0;
  for (const q of valid) {
    const dot = ref[0] * q[0] + ref[1] * q[1] + ref[2] * q[2] + ref[3] * q[3];
    const sign = dot < 0 ? -1 : 1;
    sx += q[0] * sign;
    sy += q[1] * sign;
    sz += q[2] * sign;
    sw += q[3] * sign;
  }
  return normalizeQuaternion([sx, sy, sz, sw]);
}

/**
 * 计算相对旋转四元数 q_rel = inverse(q0) × q_cur
 */
export function computeRelativeQuaternion(q0, qCur) {
  return multiplyQuaternions(invertQuaternion(q0), qCur);
}

/**
 * 根据中立位四元数 q0 判定重力竖直轴在设备局部坐标系中的主投影轴：
 * - 平放/标准 Z-up 坐标系 -> 'z'
 * - 眼镜直立佩戴（Y 轴沿重力向上）-> 'y'
 */
export function detectVerticalAxis(q0) {
  const upLocal = rotateVectorByQuaternion(invertQuaternion(q0), [0, 0, 1]);
  const absY = Math.abs(upLocal[1]);
  const absZ = Math.abs(upLocal[2]);
  if (absY > absZ) {
    return { axis: 'y', sign: upLocal[1] >= 0 ? 1 : -1 };
  }
  return { axis: 'z', sign: upLocal[2] >= 0 ? 1 : -1 };
}

/**
 * 从相对四元数 q_rel = inverse(q0) × q_cur 提取相对偏航角与俯仰角（单位：度）：
 * - deltaYawDeg: 正值表示向左转头，负值表示向右转头（可通过 yawSign 调整）
 * - deltaPitchDownDeg: 正值表示向下点头，负值表示抬头（可通过 pitchDownSign 调整）
 */
export function extractRelativeAnglesDeg(
  q0,
  qCur,
  {
    yawAxis = 'auto',
    yawSign = 1,
    pitchDownSign = -1,
  } = {}
) {
  const qRel = computeRelativeQuaternion(q0, qCur);
  const [x, y, z, w] = qRel;

  let resolvedAxis = yawAxis;
  let axisSign = 1;
  if (yawAxis === 'auto') {
    const detected = detectVerticalAxis(q0);
    resolvedAxis = detected.axis;
    axisSign = detected.sign;
  }

  let rawYawRad;
  let rawPitchRad;
  let rawRollRad;

  if (resolvedAxis === 'y') {
    // 眼镜直立佩戴：局部 Y 为偏航轴，局部 X 为俯仰轴，局部 Z 为横滚轴
    rawYawRad = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
    rawPitchRad = Math.asin(clamp(2 * (w * x - y * z), -1, 1));
    rawRollRad = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  } else {
    // 标准 Z-up：局部 Z 为偏航轴，局部 X 为俯仰轴，局部 Y 为横滚轴
    rawYawRad = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    rawPitchRad = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
    rawRollRad = Math.asin(clamp(2 * (w * y - z * x), -1, 1));
  }

  return {
    qRel,
    yawAxis: resolvedAxis,
    deltaYawDeg: rawYawRad * RAD_TO_DEG * axisSign * yawSign,
    deltaPitchDownDeg: rawPitchRad * RAD_TO_DEG * pitchDownSign,
    deltaRollDeg: rawRollRad * RAD_TO_DEG,
  };
}

/**
 * 方向训练核心判定状态机（纯逻辑，支持时间推进单测）：
 * - 死区 |deltaYaw| < 8°
 * - 有效转向阈值 |deltaYaw| >= 18° 且持续保持 >= 120ms
 * - 回正判定 |deltaYaw| <= 8° 且持续保持 >= 200ms
 */
export function createDirectionJudge(overrides = {}) {
  const cfg = { ...DEFAULT_ORIENTATION_CONFIG, ...overrides };
  let mode = 'idle'; // 'idle' | 'active' | 'recentering'
  let targetDirection = null; // 'left' | 'right'
  let holdDir = null;
  let holdSinceMs = null;
  let recenterSinceMs = null;

  function reset() {
    mode = 'idle';
    targetDirection = null;
    holdDir = null;
    holdSinceMs = null;
    recenterSinceMs = null;
  }

  function startRound(direction) {
    mode = 'active';
    targetDirection = direction;
    holdDir = null;
    holdSinceMs = null;
    recenterSinceMs = null;
  }

  function startRecenter() {
    mode = 'recentering';
    targetDirection = null;
    holdDir = null;
    holdSinceMs = null;
    recenterSinceMs = null;
  }

  function update(deltaYawDeg, timestampMs) {
    const absYaw = Math.abs(deltaYawDeg);
    const effectiveYawDeg = absYaw < cfg.deadzoneDeg ? 0 : deltaYawDeg;
    const currentDirection =
      effectiveYawDeg > 0 ? 'left' : effectiveYawDeg < 0 ? 'right' : 'center';

    if (mode === 'active') {
      const progress = clamp(absYaw / cfg.triggerDeg, 0, 1);

      if (absYaw >= cfg.triggerDeg) {
        const dir = deltaYawDeg > 0 ? 'left' : 'right';
        if (holdDir !== dir) {
          holdDir = dir;
          holdSinceMs = timestampMs;
        }
        const heldMs = timestampMs - holdSinceMs;
        if (heldMs >= cfg.holdMs) {
          const isCorrect = dir === targetDirection;
          mode = 'idle';
          return {
            status: isCorrect ? 'correct' : 'wrong',
            direction: dir,
            effectiveYawDeg,
            deltaYawDeg,
            progress: 1,
          };
        }
      } else {
        holdDir = null;
        holdSinceMs = null;
      }

      return {
        status: 'pending',
        direction: currentDirection,
        effectiveYawDeg,
        deltaYawDeg,
        progress,
      };
    }

    if (mode === 'recentering') {
      if (absYaw <= cfg.recenterDeg) {
        if (recenterSinceMs === null) {
          recenterSinceMs = timestampMs;
        }
        const heldMs = timestampMs - recenterSinceMs;
        if (heldMs >= cfg.recenterHoldMs) {
          mode = 'idle';
          return {
            status: 'recentered',
            direction: 'center',
            effectiveYawDeg: 0,
            deltaYawDeg,
            recentered: true,
          };
        }
      } else {
        recenterSinceMs = null;
      }
      return {
        status: 'recentering',
        direction: currentDirection,
        effectiveYawDeg,
        deltaYawDeg,
        recentered: false,
      };
    }

    return {
      status: 'idle',
      direction: currentDirection,
      effectiveYawDeg,
      deltaYawDeg,
      progress: 0,
    };
  }

  return {
    reset,
    startRound,
    startRecenter,
    update,
    getMode: () => mode,
  };
}

/**
 * 硬件姿态采集会话：
 * 1) 优先 AbsoluteOrientationSensor（过滤 stop 后残留缓存脏帧，等待新时间戳 reading）
 * 2) 采样 calibrateMs 计算中立位四元数 q0
 * 3) 不可用时自动降级 Gyroscope（短窗口限幅积分，每轮归零防漂移）
 * 4) 均不可用时回调 onUnavailable，交由页面提供按键兜底
 */
export function createOrientationSession(
  {
    config = {},
    onCalibrationProgress,
    onCalibrated,
    onReading,
    onFallbackGyro,
    onUnavailable,
  } = {},
  env = globalThis
) {
  const cfg = { ...DEFAULT_ORIENTATION_CONFIG, ...config };
  let active = false;
  let sensorMode = 'none'; // 'orientation' | 'gyroscope' | 'none'
  let sensor = null;
  let startupTimer = null;
  let readingHandler = null;
  let errorHandler = null;

  // 校准与四元数状态
  let calibrating = false;
  let calibrationSamples = [];
  let calibrationStartMs = null;
  let baseQuaternion = null;
  let verticalAxisInfo = { axis: 'z', sign: 1 };
  let lastSeenTimestamp = -Infinity;

  // Gyroscope 降级状态（单轮短窗口限幅积分）
  let gyroYawDeg = 0;
  let gyroPitchDownDeg = 0;
  let lastGyroTs = null;

  function clearStartupTimer() {
    if (startupTimer != null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  }

  function detachSensor() {
    clearStartupTimer();
    if (sensor) {
      if (readingHandler) {
        try {
          sensor.removeEventListener?.('reading', readingHandler);
        } catch {}
      }
      if (errorHandler) {
        try {
          sensor.removeEventListener?.('error', errorHandler);
        } catch {}
      }
      try {
        sensor.stop?.();
      } catch {}
    }
    sensor = null;
    readingHandler = null;
    errorHandler = null;
    sensorMode = 'none';
  }

  function startCalibration() {
    calibrating = true;
    calibrationSamples = [];
    calibrationStartMs = null;
    baseQuaternion = null;
    gyroYawDeg = 0;
    gyroPitchDownDeg = 0;
    lastGyroTs = null;
  }

  function resetGyroAngle() {
    gyroYawDeg = 0;
    gyroPitchDownDeg = 0;
    lastGyroTs = null;
  }

  function startGyroscopeFallback(reason) {
    if (!active) return;
    detachSensor();
    const GyroCtor = env?.Gyroscope;
    if (typeof GyroCtor !== 'function') {
      active = false;
      onUnavailable?.(reason || 'sensor-unavailable');
      return;
    }

    try {
      sensor = new GyroCtor({ frequency: cfg.frequency });
      sensorMode = 'gyroscope';
      const preStartTs = typeof sensor.timestamp === 'number' ? sensor.timestamp : -Infinity;
      lastSeenTimestamp = preStartTs;
      resetGyroAngle();

      let receivedFresh = false;
      onFallbackGyro?.(reason || 'orientation-unavailable');

      readingHandler = (event) => {
        if (!active) return;
        const ts =
          typeof event?.timestamp === 'number'
            ? event.timestamp
            : typeof sensor.timestamp === 'number'
              ? sensor.timestamp
              : Date.now();
        if (ts <= lastSeenTimestamp) return;
        lastSeenTimestamp = ts;

        const gx = Number(event?.x ?? sensor.x);
        const gy = Number(event?.y ?? sensor.y);
        const gz = Number(event?.z ?? sensor.z);
        if (!Number.isFinite(gx) || !Number.isFinite(gy) || !Number.isFinite(gz)) return;

        if (!receivedFresh) {
          receivedFresh = true;
          clearStartupTimer();
          calibrating = false;
          onCalibrationProgress?.(100);
          onCalibrated?.({ mode: 'gyroscope', q0: [0, 0, 0, 1] });
          lastGyroTs = ts;
          return;
        }

        const dtSec = lastGyroTs != null ? clamp((ts - lastGyroTs) / 1000, 0, 0.2) : 0;
        lastGyroTs = ts;

        const yawRate = cfg.gyroYawAxis === 'z' ? gz : gy;
        const pitchRate = cfg.gyroPitchAxis === 'x' ? gx : gy;
        gyroYawDeg = clamp(
          gyroYawDeg + yawRate * RAD_TO_DEG * dtSec * cfg.yawSign,
          -cfg.gyroClampDeg,
          cfg.gyroClampDeg
        );
        gyroPitchDownDeg = clamp(
          gyroPitchDownDeg + pitchRate * RAD_TO_DEG * dtSec * cfg.pitchDownSign,
          -cfg.gyroClampDeg,
          cfg.gyroClampDeg
        );

        onReading?.({
          mode: 'gyroscope',
          deltaYawDeg: gyroYawDeg,
          deltaPitchDownDeg: gyroPitchDownDeg,
          deltaRollDeg: 0,
          timestampMs: ts,
        });
      };

      errorHandler = (event) => {
        if (!active) return;
        detachSensor();
        active = false;
        onUnavailable?.(String(event?.message || event?.error || 'gyroscope-error'));
      };

      sensor.addEventListener('reading', readingHandler);
      sensor.addEventListener('error', errorHandler);

      startupTimer = setTimeout(() => {
        if (!active || receivedFresh) return;
        detachSensor();
        active = false;
        onUnavailable?.('gyroscope-timeout');
      }, cfg.startupTimeoutMs);

      sensor.start();
    } catch (err) {
      detachSensor();
      active = false;
      onUnavailable?.(String(err?.message || err || 'gyroscope-init-error'));
    }
  }

  function start() {
    stop();
    active = true;
    startCalibration();

    const OrientCtor = env?.AbsoluteOrientationSensor;
    if (typeof OrientCtor !== 'function') {
      startGyroscopeFallback('orientation-constructor-missing');
      return;
    }

    try {
      sensor = new OrientCtor({ frequency: cfg.frequency });
      sensorMode = 'orientation';
      // 屏蔽实例可能缓存的历史脏帧：记录 start 前时间戳，仅接受严格递增且非空的新 reading
      const preStartTs = typeof sensor.timestamp === 'number' ? sensor.timestamp : -Infinity;
      lastSeenTimestamp = preStartTs;
      let receivedFresh = false;

      readingHandler = (event) => {
        if (!active) return;
        const rawQuat = event?.quaternion || sensor.quaternion;
        const ts =
          typeof event?.timestamp === 'number'
            ? event.timestamp
            : typeof sensor.timestamp === 'number'
              ? sensor.timestamp
              : Date.now();

        if (!isValidQuaternion(rawQuat)) return;
        if (ts <= lastSeenTimestamp) return;
        lastSeenTimestamp = ts;

        if (!receivedFresh) {
          receivedFresh = true;
          clearStartupTimer();
        }

        const qCur = normalizeQuaternion(rawQuat);

        if (calibrating) {
          if (calibrationStartMs === null) {
            calibrationStartMs = ts;
          }
          calibrationSamples.push(qCur);
          const elapsedMs = ts - calibrationStartMs;
          const pct = clamp(Math.round((elapsedMs / Math.max(1, cfg.calibrateMs)) * 100), 10, 100);
          onCalibrationProgress?.(pct);

          if (
            elapsedMs >= cfg.calibrateMs &&
            calibrationSamples.length >= cfg.minCalibrationFrames
          ) {
            baseQuaternion = averageQuaternions(calibrationSamples);
            verticalAxisInfo = detectVerticalAxis(baseQuaternion);
            calibrating = false;
            onCalibrationProgress?.(100);
            onCalibrated?.({
              mode: 'orientation',
              q0: baseQuaternion,
              verticalAxis: verticalAxisInfo,
            });
          }
          return;
        }

        if (!baseQuaternion) return;

        const angles = extractRelativeAnglesDeg(baseQuaternion, qCur, {
          yawAxis: verticalAxisInfo.axis,
          yawSign: verticalAxisInfo.sign * cfg.yawSign,
          pitchDownSign: cfg.pitchDownSign,
        });

        onReading?.({
          mode: 'orientation',
          deltaYawDeg: angles.deltaYawDeg,
          deltaPitchDownDeg: angles.deltaPitchDownDeg,
          deltaRollDeg: angles.deltaRollDeg,
          timestampMs: ts,
        });
      };

      errorHandler = (event) => {
        if (!active) return;
        startGyroscopeFallback(String(event?.message || event?.error || 'orientation-error'));
      };

      sensor.addEventListener('reading', readingHandler);
      sensor.addEventListener('error', errorHandler);

      startupTimer = setTimeout(() => {
        if (!active || receivedFresh) return;
        startGyroscopeFallback('orientation-timeout');
      }, cfg.startupTimeoutMs);

      sensor.start();
    } catch (err) {
      startGyroscopeFallback(String(err?.message || err || 'orientation-init-error'));
    }
  }

  function recalibrate() {
    if (!active) {
      start();
      return;
    }
    if (sensorMode === 'gyroscope') {
      resetGyroAngle();
      onCalibrationProgress?.(100);
      onCalibrated?.({ mode: 'gyroscope', q0: [0, 0, 0, 1] });
      return;
    }
    startCalibration();
  }

  function stop() {
    active = false;
    calibrating = false;
    calibrationSamples = [];
    baseQuaternion = null;
    detachSensor();
  }

  return {
    start,
    recalibrate,
    resetGyroAngle,
    stop,
    getMode: () => sensorMode,
  };
}
