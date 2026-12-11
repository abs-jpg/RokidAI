'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const { createGestureStateMachine } = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'gesture-recognizer.js')).href
  );

  // 1. Gentle nod (pitch down >= 12° then return <= 6°) triggers yes
  {
    const sm = createGestureStateMachine();
    assert.equal(sm.update({ deltaYawDeg: 1, deltaPitchDownDeg: 4, timestampMs: 100 }).triggered, false);
    assert.equal(sm.update({ deltaYawDeg: 2, deltaPitchDownDeg: 13, timestampMs: 250 }).triggered, false);
    const res = sm.update({ deltaYawDeg: 1, deltaPitchDownDeg: 5, timestampMs: 520 });
    assert.equal(res.triggered, true);
    assert.equal(res.gesture, 'nod');
    assert.equal(res.answer, true);
    assert.equal(sm.isLocked(), true);

    // Further movement while locked is ignored
    assert.equal(sm.update({ deltaYawDeg: -20, deltaPitchDownDeg: 0, timestampMs: 600 }).triggered, false);
    assert.equal(sm.update({ deltaYawDeg: 20, deltaPitchDownDeg: 0, timestampMs: 700 }).triggered, false);
  }

  // 2. Nod rejected by axial exclusion when |yaw| >= 12°
  {
    const sm = createGestureStateMachine();
    sm.update({ deltaYawDeg: 0, deltaPitchDownDeg: 14, timestampMs: 100 });
    // Large yaw interrupts nod candidate
    sm.update({ deltaYawDeg: 14, deltaPitchDownDeg: 10, timestampMs: 200 });
    const res = sm.update({ deltaYawDeg: 2, deltaPitchDownDeg: 3, timestampMs: 300 });
    assert.equal(res.triggered, false);
  }

  // 3. Bidirectional shake: LEFT -> RIGHT triggers no
  {
    const sm = createGestureStateMachine();
    assert.equal(sm.update({ deltaYawDeg: 15, deltaPitchDownDeg: 1, timestampMs: 100 }).triggered, false);
    assert.equal(sm.update({ deltaYawDeg: 0, deltaPitchDownDeg: 0, timestampMs: 320 }).triggered, false);
    const res = sm.update({ deltaYawDeg: -16, deltaPitchDownDeg: 2, timestampMs: 580 });
    assert.equal(res.triggered, true);
    assert.equal(res.gesture, 'shake');
    assert.equal(res.answer, false);
  }

  // 4. Bidirectional shake: RIGHT -> LEFT ALSO triggers no
  {
    const sm = createGestureStateMachine();
    assert.equal(sm.update({ deltaYawDeg: -16, deltaPitchDownDeg: -2, timestampMs: 100 }).triggered, false);
    const res = sm.update({ deltaYawDeg: 15, deltaPitchDownDeg: 1, timestampMs: 480 });
    assert.equal(res.triggered, true);
    assert.equal(res.gesture, 'shake');
    assert.equal(res.answer, false);
  }

  // 5. Shake rejected if opposite turn exceeds 1600ms window
  {
    const sm = createGestureStateMachine();
    sm.update({ deltaYawDeg: 16, deltaPitchDownDeg: 0, timestampMs: 100 });
    const res = sm.update({ deltaYawDeg: -16, deltaPitchDownDeg: 0, timestampMs: 1850 });
    assert.equal(res.triggered, false);
  }

  // 6. Shake rejected by axial exclusion when |pitch| >= 12°
  {
    const sm = createGestureStateMachine();
    sm.update({ deltaYawDeg: 16, deltaPitchDownDeg: 0, timestampMs: 100 });
    sm.update({ deltaYawDeg: 0, deltaPitchDownDeg: 14, timestampMs: 250 });
    const res = sm.update({ deltaYawDeg: -16, deltaPitchDownDeg: 0, timestampMs: 400 });
    assert.equal(res.triggered, false);
  }

  // 7. Reset unlocks for next sentence
  {
    const sm = createGestureStateMachine();
    sm.update({ deltaYawDeg: 0, deltaPitchDownDeg: 14, timestampMs: 100 });
    assert.equal(sm.update({ deltaYawDeg: 0, deltaPitchDownDeg: 4, timestampMs: 300 }).triggered, true);
    sm.reset();
    assert.equal(sm.isLocked(), false);
    sm.update({ deltaYawDeg: -15, deltaPitchDownDeg: 0, timestampMs: 400 });
    const second = sm.update({ deltaYawDeg: 15, deltaPitchDownDeg: 0, timestampMs: 700 });
    assert.equal(second.triggered, true);
    assert.equal(second.gesture, 'shake');
  }

  console.log('[PASS] gesture.test.cjs — all nod, bidirectional shake, and axial-mutex tests passed');
}

main().catch((err) => {
  console.error('[FAIL] gesture.test.cjs:', err);
  process.exit(1);
});
