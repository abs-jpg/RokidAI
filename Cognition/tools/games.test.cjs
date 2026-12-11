'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const attentionMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'data', 'attention-rounds.js')).href
  );
  const memoryMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'data', 'memory-lists.js')).href
  );
  const songMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'data', 'song-library.js')).href
  );
  const sessionMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'session-state.js')).href
  );
  const inputMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'input-guard.js')).href
  );
  const audioMod = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'audio-controller.js')).href
  );

  // 1. Attention rounds: progressive swap counts, deterministic final slot tracking, arc classes
  {
    const rounds = attentionMod.createAttentionRounds(() => 0.4);
    assert.equal(rounds.length, 5);
    assert.deepEqual(
      rounds.map((r) => r.swapCount),
      [1, 2, 3, 4, 5]
    );
    assert.deepEqual(
      rounds.map((r) => r.swapDurationMs),
      [1100, 950, 850, 750, 650]
    );

    for (const round of rounds) {
      const sim = attentionMod.simulateAttentionRound(round.cards, round.targetCardId, round.swaps);
      assert.equal(sim.targetFinalSlot, round.expectedFinalSlot);
      assert.ok(sim.targetFinalSlot >= 0 && sim.targetFinalSlot <= 2);
      assert.equal(sim.finalCards[sim.targetFinalSlot].id, round.targetCardId);
    }

    assert.equal(attentionMod.getSwapAnimationClass(0, [0, 1]), 'swap-0-to-1-up');
    assert.equal(attentionMod.getSwapAnimationClass(1, [0, 1]), 'swap-1-to-0-down');
    assert.equal(attentionMod.getSwapAnimationClass(0, [2, 0]), 'swap-0-to-2-up');
    assert.equal(attentionMod.getSwapAnimationClass(2, [2, 0]), 'swap-2-to-0-down');
    assert.equal(attentionMod.getSwapAnimationClass(1, [0, 2]), '');
  }

  // 2. Memory lists: exact 3->3->4->4->5 progression, ZERO distractors, strict derangement
  {
    for (let seed = 1; seed <= 50; seed += 1) {
      let s = seed;
      const rng = () => {
        s = (s * 1664525 + 1013904223) % 4294967296;
        return s / 4294967296;
      };
      const rounds = memoryMod.createMemoryRounds(rng);
      assert.equal(rounds.length, 5);
      assert.deepEqual(
        rounds.map((r) => r.itemCount),
        [3, 3, 4, 4, 5]
      );
      assert.deepEqual(
        rounds.map((r) => r.memorizeMs),
        [8000, 6000, 9000, 7000, 9500]
      );

      for (const round of rounds) {
        assert.equal(round.items.length, round.itemCount);
        assert.equal(round.options.length, round.itemCount);
        // Same multiset (zero distractor items)
        assert.deepEqual(round.options.slice().sort(), round.items.slice().sort());
        // Strict derangement: no item stays at its original index
        for (let i = 0; i < round.items.length; i += 1) {
          assert.notEqual(
            round.options[i],
            round.items[i],
            `Derangement violated at index ${i}: ${round.items} vs ${round.options}`
          );
        }
        assert.equal(memoryMod.isMemorySequenceCorrect(round.items, round.items.slice()), true);
        assert.equal(memoryMod.isMemorySequenceCorrect(round.items, round.options), false);
      }
    }
  }

  // 3. Song library: 4..7 lines, 1..3 keywords, exact UTF-16 highlight indices
  {
    assert.equal(songMod.SONG_LIBRARY.length, 4);
    assert.deepEqual(
      songMod.SONG_LIBRARY.map((s) => s.lines.length),
      [4, 5, 6, 7]
    );
    assert.deepEqual(
      songMod.SONG_LIBRARY.map((s) => s.keywords.length),
      [1, 2, 2, 3]
    );

    for (const song of songMod.SONG_LIBRARY) {
      const positiveCount = song.lines.filter((l) => l.hasKeyword).length;
      const negativeCount = song.lines.filter((l) => !l.hasKeyword).length;
      assert.ok(positiveCount >= 1 && negativeCount >= 1, `Song ${song.id} needs both yes/no lines`);

      for (const line of song.lines) {
        if (line.hasKeyword) {
          const sliced = line.text.slice(
            line.highlightStart,
            line.highlightStart + line.highlightLength
          );
          assert.equal(sliced, line.matchedKeyword);
          assert.ok(song.keywords.includes(line.matchedKeyword));
        } else {
          assert.equal(line.highlightStart, 0);
          assert.equal(line.highlightLength, 0);
        }
      }
    }

    const r0 = songMod.selectSongByRotation(0);
    const r3 = songMod.selectSongByRotation(3);
    assert.equal(r0.nextRotationIndex, 1);
    assert.equal(r3.nextRotationIndex, 0);
  }

  // 4. Training session state & accuracy rounding
  {
    const session = sessionMod.createTrainingSession({ gameId: 'attention', totalCount: 5 });
    session.recordAnswer(true);
    session.recordAnswer(true);
    session.recordAnswer(false);
    session.recordAnswer(true);
    session.recordAnswer(true);
    // Extra call beyond totalCount must be ignored
    const snap = session.recordAnswer(true);
    assert.equal(snap.answeredCount, 5);
    assert.equal(snap.correctCount, 4);
    assert.equal(snap.accuracyPercent, 80);

    for (let i = 0; i < 4; i += 1) {
      assert.equal(session.advanceRound().done, false);
    }
    const last = session.advanceRound();
    assert.equal(last.done, true);
    assert.equal(last.snapshot.phase, 'result');
  }

  // 5. Input guard: return echo suppression, swipe 4-way + debounce, double-tap back, confirm debounce, nav lock
  {
    inputMod.resetEchoState();
    inputMod.markReturnEcho({ backMs: 300, confirmMs: 350, now: 1000 });
    assert.equal(inputMod.isSuppressedEcho({ code: 'Backspace' }, 1100), true);
    assert.equal(inputMod.isSuppressedEcho({ code: 'Enter' }, 1320), true);
    assert.equal(inputMod.isSuppressedEcho({ code: 'Backspace' }, 1320), false);
    assert.equal(inputMod.isSuppressedEcho({ code: 'Enter' }, 1400), false);

    assert.equal(inputMod.getNavDirection({ code: 'ArrowUp' }), -1);
    assert.equal(inputMod.getNavDirection({ code: 'ArrowLeft' }), -1);
    assert.equal(inputMod.getNavDirection({ code: 'ArrowDown' }), 1);
    assert.equal(inputMod.getNavDirection({ code: 'ArrowRight' }), 1);
    assert.equal(inputMod.getNavDirection({ code: 'Enter' }), 0);

    const navGuard = inputMod.createNavGuard(180);
    assert.equal(navGuard.canAccept(1000), true);
    assert.equal(navGuard.canAccept(1080), false); // prevents 2-item swipe bounce-back
    assert.equal(navGuard.canAccept(1180), true);

    const doubleTap = inputMod.createDoubleTapBackGuard({ windowMs: 380, bounceMs: 60 });
    assert.equal(doubleTap.recordTap(1000), false);
    assert.equal(doubleTap.recordTap(1030), false); // bounce ignored
    assert.equal(doubleTap.recordTap(1240), true); // valid double-tap back
    assert.equal(doubleTap.recordTap(1400), false); // reset after trigger

    const guard = inputMod.createConfirmGuard(280);
    assert.equal(guard.canAccept(1000), true);
    assert.equal(guard.canAccept(1200), false);
    assert.equal(guard.canAccept(1280), true);

    const page = { navigating: false };
    let completeCb = null;
    const fakeWx = {
      navigateTo: (opts) => {
        completeCb = opts.complete;
      },
    };
    assert.equal(inputMod.safeNavigateTo(page, fakeWx, '/pages/attention/index'), true);
    assert.equal(inputMod.safeNavigateTo(page, fakeWx, '/pages/memory/index'), false);
    completeCb();
    assert.equal(page.navigating, false);
    assert.equal(inputMod.safeNavigateTo(page, fakeWx, '/pages/memory/index'), true);
  }

  // 6. Audio controller: onCanplay -> play sequence, single-source mutex, Sound fallback, clean destruction
  {
    const players = [];
    const soundsPlayed = [];
    let speakCalled = false;

    class FakeAudioPlayer {
      constructor() {
        this.destroyed = false;
        this.played = false;
        this.handlers = {};
        players.push(this);
      }
      onCanplay(fn) {
        this.handlers.canplay = fn;
      }
      onPlay(fn) {
        this.handlers.play = fn;
      }
      onEnded(fn) {
        this.handlers.ended = fn;
      }
      onError(fn) {
        this.handlers.error = fn;
      }
      play() {
        this.played = true;
        this.handlers.play?.();
      }
      pause() {}
      stop() {}
      destroy() {
        this.destroyed = true;
      }
    }
    class FakeSound {
      constructor(src) {
        this.src = src;
        this.destroyed = false;
        this.stopped = 0;
      }
      play() {
        soundsPlayed.push(this.src);
      }
      stop() {
        this.stopped += 1;
      }
      destroy() {
        this.destroyed = true;
      }
    }

    const ctrl = audioMod.createAudioController({
      AudioPlayer: FakeAudioPlayer,
      Sound: FakeSound,
      speechSynthesis: {
        speak: () => {
          speakCalled = true;
        },
      },
    });

    // Must wait for onCanplay before calling play()
    const p1 = ctrl.playClip('/assets/audio/prompts/direction_left.wav');
    assert.equal(players[0].played, false, 'AudioPlayer must wait for onCanplay before play()');
    players[0].handlers.canplay();
    assert.equal(players[0].played, true);

    // Preempting with a second clip aborts and destroys the first
    const p2 = ctrl.playClip('/assets/audio/prompts/direction_right.wav');
    const r1 = await p1;
    assert.equal(r1.aborted, true);
    assert.equal(players[0].destroyed, true);

    players[1].handlers.canplay();
    players[1].handlers.ended();
    const r2 = await p2;
    assert.equal(r2.ended, true);
    assert.equal(players[1].destroyed, true);

    // On AudioPlayer error, automatically falls back to Sound(src)
    const p3 = ctrl.playClip('/assets/audio/songs/song1_01.wav', { durationMs: 800 });
    players[2].handlers.error(new Error('wav-unsupported'));
    const r3 = await p3;
    assert.equal(r3.ended, true);
    assert.equal(r3.via, 'sound');
    assert.ok(soundsPlayed.includes('/assets/audio/songs/song1_01.wav'));

    const ttsRes = await ctrl.speakControlled('测试');
    assert.equal(speakCalled, false);
    assert.equal(ttsRes.error, 'tts-unavailable');

    const gapOk = await ctrl.stopForMic(20);
    assert.equal(gapOk, true);

    ctrl.destroy();
  }

  console.log('[PASS] games.test.cjs — all attention, memory, song, session, input, and audio tests passed');
}

main().catch((err) => {
  console.error('[FAIL] games.test.cjs:', err);
  process.exit(1);
});
