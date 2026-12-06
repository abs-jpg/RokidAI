'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const orientationMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'orientation-controller.js')).href
  );
  const directionMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'data', 'direction-rounds.js')).href
  );

  const {
    normalizeQuaternion,
    averageQuaternions,
    quaternionFromAxisAngle,
    multiplyQuaternions,
    extractRelativeAnglesDeg,
    createDirectionJudge,
    createOrientationSession,
  } = orientationMod;
  const { createDirectionRounds, DIRECTION_TIMEOUTS_MS } = directionMod;

  // 1. Cross ±180° boundary without jump (Z-up reference)
  {
    const q0 = quaternionFromAxisAngle([0, 0, 1], 175);
    const qLeft = quaternionFromAxisAngle([0, 0, 1], -165); // +20° left across +180°
    const resLeft = extractRelativeAnglesDeg(q0, qLeft);
    assert.ok(
      Math.abs(resLeft.deltaYawDeg - 20) < 0.05,
      `Expected +20 deg across +180 boundary, got ${resLeft.deltaYawDeg}`
    );

    const q0Neg = quaternionFromAxisAngle([0, 0, 1], -172);
    const qRight = quaternionFromAxisAngle([0, 0, 1], 168); // -20° right across -180°
    const resRight = extractRelativeAnglesDeg(q0Neg, qRight);
    assert.ok(
      Math.abs(resRight.deltaYawDeg - -20) < 0.05,
      `Expected -20 deg across -180 boundary, got ${resRight.deltaYawDeg}`
    );
  }

  // 2. Upright glasses orientation (pitched +90° around X, turning around Earth Z + crossing ±180°)
  {
    const uprightBase = quaternionFromAxisAngle([1, 0, 0], 90);
    const facingNorth = multiplyQuaternions(quaternionFromAxisAngle([0, 0, 1], 176), uprightBase);
    const turnedLeft24 = multiplyQuaternions(quaternionFromAxisAngle([0, 0, 1], -160), uprightBase);
    const res = extractRelativeAnglesDeg(facingNorth, turnedLeft24);
    assert.equal(res.yawAxis, 'y');
    assert.ok(
      Math.abs(res.deltaYawDeg - 24) < 0.05,
      `Expected upright left turn +24 deg, got ${res.deltaYawDeg}`
    );
    assert.ok(Math.abs(res.deltaPitchDownDeg) < 0.05);
  }

  // 3. Hemisphere-aligned quaternion averaging (q and -q should NOT cancel out)
  {
    const q = quaternionFromAxisAngle([0, 0, 1], 45);
    const negQ = q.map((v) => -v);
    const avg = averageQuaternions([q, negQ, q]);
    const dot = Math.abs(avg[0] * q[0] + avg[1] * q[1] + avg[2] * q[2] + avg[3] * q[3]);
    assert.ok(dot > 0.9999, `Hemisphere-aligned average failed, dot=${dot}`);
  }

  // 4. Direction judge: deadzone, brief jitter rejection, valid hold, opposite wrong, recenter
  {
    const judge = createDirectionJudge({
      deadzoneDeg: 8,
      triggerDeg: 18,
      holdMs: 120,
      recenterDeg: 8,
      recenterHoldMs: 200,
    });

    judge.startRound('left');
    // Inside deadzone
    let r = judge.update(5, 100);
    assert.equal(r.status, 'pending');
    assert.equal(r.effectiveYawDeg, 0);

    // Brief spike < 120ms should NOT trigger
    r = judge.update(20, 200);
    assert.equal(r.status, 'pending');
    r = judge.update(20, 280);
    assert.equal(r.status, 'pending');
    r = judge.update(10, 310); // dropped below threshold before 120ms
    assert.equal(r.status, 'pending');

    // Sustained hold >= 120ms triggers correct
    r = judge.update(19, 400);
    assert.equal(r.status, 'pending');
    r = judge.update(21, 520);
    assert.equal(r.status, 'correct');

    // Recenter requires <= 8° continuously for >= 200ms
    judge.startRecenter();
    assert.equal(judge.update(15, 600).recentered, false);
    assert.equal(judge.update(6, 700).recentered, false);
    assert.equal(judge.update(4, 850).recentered, false);
    assert.equal(judge.update(11, 880).recentered, false); // bounced out, resets timer
    assert.equal(judge.update(5, 900).recentered, false);
    assert.equal(judge.update(3, 1100).recentered, true);

    // Opposite direction triggers wrong
    judge.startRound('left');
    assert.equal(judge.update(-20, 1200).status, 'pending');
    assert.equal(judge.update(-22, 1330).status, 'wrong');
  }

  // 5. OrientationSession filters stale cached frames & calibrates fresh q0
  {
    class FakeOrientationSensor {
      constructor() {
        this.listeners = new Map();
        this.timestamp = 500; // stale cached timestamp
        this.quaternion = [0, 0, 0, 1];
        this.stopped = false;
      }
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      }
      removeEventListener(type) {
        this.listeners.delete(type);
      }
      start() {}
      stop() {
        this.stopped = true;
      }
      emitReading(quat, ts) {
        this.quaternion = quat;
        this.timestamp = ts;
        this.listeners.get('reading')?.({ quaternion: quat, timestamp: ts });
      }
    }

    let sensorInstance = null;
    const fakeEnv = {
      AbsoluteOrientationSensor: class extends FakeOrientationSensor {
        constructor(opts) {
          super(opts);
          sensorInstance = this;
        }
      },
    };

    let calibrated = false;
    const readings = [];
    const session = createOrientationSession(
      {
        config: { calibrateMs: 300, minCalibrationFrames: 3 },
        onCalibrated: () => {
          calibrated = true;
        },
        onReading: (r) => readings.push(r),
      },
      fakeEnv
    );

    session.start();
    const qBase = quaternionFromAxisAngle([0, 0, 1], 10);
    // Stale frame (timestamp <= 500) must be ignored
    sensorInstance.emitReading(qBase, 500);
    assert.equal(calibrated, false);

    // Fresh frames spanning 300ms calibrate q0
    sensorInstance.emitReading(qBase, 1000);
    sensorInstance.emitReading(qBase, 1150);
    assert.equal(calibrated, false);
    sensorInstance.emitReading(qBase, 1320);
    assert.equal(calibrated, true);

    // Relative reading +25°
    sensorInstance.emitReading(quaternionFromAxisAngle([0, 0, 1], 35), 1400);
    assert.equal(readings.length, 1);
    assert.ok(Math.abs(readings[0].deltaYawDeg - 25) < 0.05);

    session.stop();
    assert.equal(sensorInstance.stopped, true);
  }

  // 6. Fallback to Gyroscope on orientation error & fallback to unavailable when neither exists
  {
    let gyroInstance = null;
    class FailingOrient {
      constructor() {
        this.listeners = new Map();
      }
      addEventListener(t, fn) {
        this.listeners.set(t, fn);
      }
      removeEventListener() {}
      start() {
        this.listeners.get('error')?.({ message: 'no-orientation' });
      }
      stop() {}
    }
    class FakeGyro {
      constructor() {
        this.listeners = new Map();
        gyroInstance = this;
      }
      addEventListener(t, fn) {
        this.listeners.set(t, fn);
      }
      removeEventListener() {}
      start() {}
      stop() {}
      emit(x, y, z, ts) {
        this.listeners.get('reading')?.({ x, y, z, timestamp: ts });
      }
    }

    let mode = null;
    let lastYaw = 0;
    const session = createOrientationSession(
      {
        onCalibrated: (info) => {
          mode = info.mode;
        },
        onReading: (r) => {
          lastYaw = r.deltaYawDeg;
        },
      },
      { AbsoluteOrientationSensor: FailingOrient, Gyroscope: FakeGyro }
    );
    session.start();
    gyroInstance.emit(0, 0, 0, 1000);
    assert.equal(mode, 'gyroscope');
    // 1 rad/s around Y for 0.1s -> ~5.73 deg
    gyroInstance.emit(0, 1.0, 0, 1100);
    assert.ok(Math.abs(lastYaw - 5.7296) < 0.1);
    session.resetGyroAngle();
    gyroInstance.emit(0, 0, 0, 1150);
    assert.equal(lastYaw, 0);
    session.stop();

    let unavailableReason = '';
    const emptySession = createOrientationSession(
      {
        onUnavailable: (reason) => {
          unavailableReason = reason;
        },
      },
      {}
    );
    emptySession.start();
    assert.ok(unavailableReason.length > 0);
  }

  // 7. Direction rounds balance (5 rounds, >= 2 left and >= 2 right)
  {
    for (let seed = 0; seed < 40; seed += 1) {
      let s = seed + 1;
      const rng = () => {
        s = (s * 1664525 + 1013904223) % 4294967296;
        return s / 4294967296;
      };
      const rounds = createDirectionRounds(rng);
      assert.equal(rounds.length, 5);
      const leftCount = rounds.filter((r) => r.direction === 'left').length;
      const rightCount = rounds.filter((r) => r.direction === 'right').length;
      assert.ok(leftCount >= 2 && rightCount >= 2, `Imbalanced rounds: L=${leftCount} R=${rightCount}`);
      assert.deepEqual(
        rounds.map((r) => r.timeoutMs),
        DIRECTION_TIMEOUTS_MS
      );
    }
  }

  assert.deepEqual(normalizeQuaternion([0, 0, 0, 0]), [0, 0, 0, 1]);
  console.log('[PASS] orientation.test.cjs — all quaternion, ±180°, judge, and fallback tests passed');
}

main().catch((err) => {
  console.error('[FAIL] orientation.test.cjs:', err);
  process.exit(1);
});
