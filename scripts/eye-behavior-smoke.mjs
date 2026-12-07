import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EyeBehavior, LoudnessEnvelope } from '../components/eyeBehavior.ts';
import { createEyeSignalReader, publishInterruption, publishMicLevel } from '../utils/eyeSignals.ts';
import { DEMO_INTERRUPT_AT, parseVoiceDemoMode, syntheticSyllables, voiceDemoFrame } from '../utils/syntheticSpeech.ts';
import { createStreamVoiceTap, createVoiceLevelMeter, voiceLevelFromSamples, VOICE_LEVEL_GAIN } from '../utils/voiceMeter.ts';
import * as voiceMeter from '../utils/voiceMeter.ts';

const FRAME = 1 / 60;
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ~${expected}, got ${actual}`);

/** Steps an eye from `from` to `to` seconds at 60 fps, calling `each` after every frame. */
function run(eye, from, to, { audio = () => 0, mic, state = {}, each } = {}) {
  for (let t = from; t < to - 1e-9; t += FRAME) {
    eye.update(t, FRAME, {
      audio: audio(t), mic: mic ? mic(t) : undefined,
      active: true, processing: false, visual: false, error: false, reducedMotion: false,
      ...state,
    });
    each?.(t);
  }
}

const peaks = values => values.filter((value, index) =>
  index > 0 && index < values.length - 1 && value > values[index - 1] && value >= values[index + 1] && value > 0.3).length;
const swing = values => Math.max(...values) - Math.min(...values);
/** How many frames `follower` trails `leader` by: the shift at which they line up best. */
function lagFrames(leader, follower, maxLag = 12) {
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const leaderMean = mean(leader);
  const followerMean = mean(follower);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let index = maxLag; index < leader.length - maxLag; index++) {
      score += (leader[index] - leaderMean) * (follower[index + lag] - followerMean);
    }
    if (score > bestScore) { bestScore = score; best = lag; }
  }
  return best;
}

// Glances, blinks and fidgets are randomised; pin them so each case is exact.
// 0.5 keeps every random glance on centre.
const realRandom = Math.random;
let random = 0.5;
Math.random = () => random;

try {
  /* ---- the meter both voice providers share ------------------------------ */
  {
    const sine = Float32Array.from({ length: 1024 }, (_, index) => 0.1 * Math.sin(index / 5));
    near(voiceLevelFromSamples(sine), (0.1 / Math.SQRT2) * VOICE_LEVEL_GAIN, 0.01, 'RMS of a sine, scaled');
    assert.equal(voiceLevelFromSamples(new Float32Array(0)), 0);
    assert.equal(voiceLevelFromSamples(Float32Array.from({ length: 64 }, () => 1)), 1, 'the level is capped at 1');

    const floatAnalyser = { fftSize: 0, getFloatTimeDomainData(target) { target.set(sine.subarray(0, target.length)); } };
    const readFloat = createVoiceLevelMeter(floatAnalyser, 48000);
    assert.equal(floatAnalyser.fftSize, 1024, 'about 20 ms of audio at 48 kHz');
    near(readFloat(), 0.269, 0.02, 'float waveform path');

    const byteAnalyser = { fftSize: 0, getByteTimeDomainData(target) { for (let i = 0; i < target.length; i++) target[i] = 128 + Math.round(12.8 * Math.sin(i / 5)); } };
    const readByte = createVoiceLevelMeter(byteAnalyser, 24000);
    assert.equal(byteAnalyser.fftSize, 512, 'about 20 ms of audio at 24 kHz');
    for (const [rate, size] of [[16000, 512], [44100, 1024], [96000, 2048], [192000, 4096], [Number.NaN, 1024], [0, 1024]]) {
      const analyser = { fftSize: 0 };
      createVoiceLevelMeter(analyser, rate);
      assert.equal(analyser.fftSize, size, `about 20 ms of audio at ${rate} Hz`);
    }
    near(readByte(), 0.269, 0.03, '8-bit waveform fallback');

    assert.equal(createVoiceLevelMeter({ fftSize: 0 }, 48000)(), 0, 'an analyser with no waveform reads as silence');
  }

  /* ---- the tap for a WebRTC voice stream on an audio element --------------- */
  {
    // Realtime speech plays on an audio element as a WebRTC stream. Chromium
    // feeds a MediaElementSource silence for those, so the level is read from
    // the stream itself.
    const tone = Float32Array.from({ length: 1024 }, (_, index) => 0.1 * Math.sin(index / 5));
    const makeContext = ({ failing = false } = {}) => {
      const context = {
        sampleRate: 48000, taps: 0, disconnected: 0, speakerConnections: 0, destination: {},
        createMediaStreamSource() {
          context.taps += 1;
          if (failing) throw new Error('not supported');
          return {
            connect(node) { if (node === context.destination) context.speakerConnections += 1; },
            disconnect() { context.disconnected += 1; },
          };
        },
        createAnalyser() {
          return {
            fftSize: 0,
            connect(node) { if (node === context.destination) context.speakerConnections += 1; },
            getFloatTimeDomainData(target) { target.set(tone.subarray(0, target.length)); },
          };
        },
      };
      return context;
    };
    const makeStream = (tracks = 1) => ({ getAudioTracks: () => Array.from({ length: tracks }, () => ({})) });

    const context = makeContext();
    const tap = createStreamVoiceTap(context);
    const element = { srcObject: null, muted: false };
    assert.equal(tap.read(element), 0, 'no stream yet: silence');
    element.srcObject = { getAudioTracks: () => [] };
    assert.equal(tap.read(element), 0, 'a stream with no audio track yet: silence');
    assert.equal(context.taps, 0, 'and nothing is tapped until the track arrives');

    element.srcObject = makeStream();
    near(tap.read(element), 0.269, 0.02, 'the stream itself is metered');
    for (let frame = 0; frame < 120; frame++) tap.read(element);
    assert.equal(context.taps, 1, 'one tap per stream, not one per frame');
    assert.equal(context.speakerConnections, 0, 'the tap never reaches the speakers, so nothing plays twice');

    element.muted = true;
    assert.equal(tap.read(element), 0, 'a muted element reads as silence');
    element.muted = false;

    element.srcObject = makeStream();
    near(tap.read(element), 0.269, 0.02, 'a replaced stream is tapped afresh');
    assert.deepEqual([context.taps, context.disconnected], [2, 1], 'and the old tap is let go');

    element.srcObject = null;
    assert.equal(tap.read(element), 0, 'stream removed: silence');
    assert.equal(context.disconnected, 2, 'and its tap is let go');
    tap.release();
    assert.equal(context.disconnected, 2, 'releasing twice is harmless');

    const broken = makeContext({ failing: true });
    const brokenTap = createStreamVoiceTap(broken);
    const brokenElement = { srcObject: makeStream(), muted: false };
    for (let frame = 0; frame < 60; frame++) assert.equal(brokenTap.read(brokenElement), 0);
    assert.equal(broken.taps, 1, 'a browser that cannot tap the stream is asked once, not every frame');
  }

  /* ---- loudness envelope --------------------------------------------------- */
  {
    const envelope = new LoudnessEnvelope(0.035, 0.45);
    const events = [];
    for (let t = 0; t < 4; t += FRAME) {
      envelope.update(t >= 1 && t < 2 ? syntheticSyllables(t - 1) : 0, t, FRAME);
      if (envelope.started) events.push(['started', t]);
      if (envelope.stopped) events.push(['stopped', t, envelope.talkedFor]);
    }
    assert.deepEqual(events.map(event => event[0]), ['started', 'stopped'], 'one stretch of talking, held through the gaps between syllables');
    near(events[0][1], 1, 0.05, 'talking starts with the first sound');
    near(events[1][1], 2.5, 0.1, 'talking ends after the hold');
    near(events[1][2], 1.05, 0.15, 'the stretch lasted about a second');
    assert.equal(envelope.pulse, 0, 'silence is exactly zero');
  }
  {
    // The pattern stresses every fifth syllable (index 2, 7, 12, ...).
    const envelope = new LoudnessEnvelope(0.035, 0.45);
    const hits = new Set();
    for (let t = 0; t < 12; t += FRAME) {
      envelope.update(syntheticSyllables(t), t, FRAME);
      if (envelope.stress > 0) hits.add(Math.floor(t * 4.8));
    }
    const syllables = Array.from({ length: Math.floor(12 * 4.8) - 5 }, (_, index) => index + 5); // skip the settling-in
    const stressed = syllables.filter(index => index % 5 === 2);
    const plain = syllables.filter(index => index % 5 !== 2);
    const caught = stressed.filter(index => hits.has(index)).length;
    const mistaken = plain.filter(index => hits.has(index)).length;
    assert.ok(caught >= stressed.length - 1, `stressed syllables are picked out (${caught} of ${stressed.length})`);
    assert.ok(mistaken <= 1, `ordinary syllables are not (${mistaken} of ${plain.length})`);
  }

  /* ---- the pulse follows each syllable -------------------------------------- */
  for (const [label, gain] of [['normal voice', 1], ['quiet provider', 0.3], ['loud provider', 1.9]]) {
    const eye = new EyeBehavior();
    const flare = [];
    const ring = [];
    const pupil = [];
    let speakFloor = 1;
    run(eye, 0, 4, {
      audio: t => Math.min(1, syntheticSyllables(t) * gain),
      each: t => {
        if (t < 2) return; // let the levelling settle
        flare.push(eye.flare);
        ring.push(eye.ring);
        pupil.push(eye.pupil);
        speakFloor = Math.min(speakFloor, eye.speak);
      },
    });
    // 2 s at 4.8 syllables a second is 9 or 10 syllables.
    assert.ok(swing(flare) > 0.55, `${label}: the corona flare swings with the voice (${swing(flare).toFixed(2)})`);
    assert.ok(peaks(flare) >= 8 && peaks(flare) <= 11, `${label}: one flare per syllable (${peaks(flare)})`);
    assert.ok(swing(ring) > 0.3, `${label}: the rings swing too (${swing(ring).toFixed(2)})`);
    assert.ok(swing(pupil) > 0.03, `${label}: the pupil tightens on each syllable (${swing(pupil).toFixed(3)})`);
    assert.ok(Math.max(...flare) > 0.8 && Math.min(...flare) < 0.3, `${label}: uses the full range without clipping`);
    assert.ok(speakFloor > 0.9, `${label}: "speaking" holds between syllables (${speakFloor.toFixed(2)})`);
    // The rings answer a beat after the corona.
    const lag = lagFrames(flare, ring);
    assert.ok(lag >= 1 && lag <= 6, `${label}: the rings trail the corona by 1–6 frames (${lag})`);
  }

  /* ---- silence, and coming back to rest --------------------------------------- */
  {
    const eye = new EyeBehavior();
    run(eye, 0, 2, { audio: syntheticSyllables });
    run(eye, 2, 5);
    assert.equal(eye.flare, 0, 'no flare in silence');
    assert.ok(eye.speak < 0.05, 'speaking fades out');
    assert.ok(Math.abs(eye.ring) < 0.1, 'the rings rest (breathing only)');
    assert.deepEqual([eye.ripples[1], eye.ripples[3]], [0, 0], 'no ripples left over');
  }

  /* ---- stressed words ripple outward --------------------------------------- */
  {
    // Even syllables, with or without one twice as loud at 2.5 s. Only that
    // syllable differs, so only stress detection can tell the two runs apart.
    const speech = loudIndex => t => {
      const index = Math.floor(t * 4.8);
      const phase = t * 4.8 - index;
      return 0.06 + 0.5 * (index === loudIndex ? 1 : 0.5) * Math.pow(Math.sin(Math.PI * phase), 1.6);
    };
    const watch = audio => {
      const eye = new EyeBehavior();
      const seen = { zoom: 1, strength: 0, radii: [] };
      run(eye, 0, 3.4, {
        audio,
        each: t => {
          if (t < 2.5) return; // after the opening intake and its ripple have passed
          seen.zoom = Math.max(seen.zoom, eye.zoom);
          for (const slot of [0, 2]) {
            seen.strength = Math.max(seen.strength, eye.ripples[slot + 1]);
            if (eye.ripples[slot + 1] > 0.05) seen.radii.push(eye.ripples[slot]);
          }
        },
      });
      return seen;
    };
    const plain = watch(speech(-1));
    const stressed = watch(speech(12));
    assert.equal(plain.strength, 0, 'even speech sends no ripples');
    assert.ok(stressed.strength > 0.4, `a stressed word sends a ripple through the rings (${stressed.strength.toFixed(2)})`);
    assert.ok(stressed.radii.every(radius => radius >= 0.7 && radius <= 1), 'ripples stay inside the HUD bands');
    assert.ok(stressed.radii.length > 10 && stressed.radii[1] > stressed.radii[0], 'Jasper\'s ripples travel outward');
    assert.ok(stressed.zoom > plain.zoom + 0.01, `and widens the eye (${plain.zoom.toFixed(3)} -> ${stressed.zoom.toFixed(3)})`);
  }

  /* ---- a new sentence opens with an intake ---------------------------------- */
  {
    const eye = new EyeBehavior();
    run(eye, 0, 3);
    const before = eye.pupil;
    let widest = 0;
    let earlyFlare = 0;
    run(eye, 3, 3.1, { audio: t => syntheticSyllables(t - 3 + 0.08), each: () => { widest = Math.max(widest, eye.pupil); earlyFlare = Math.max(earlyFlare, eye.flare); } });
    assert.ok(widest > before + 0.02, `the pupil widens before the first word (${before.toFixed(3)} -> ${widest.toFixed(3)})`);
    assert.ok(earlyFlare < 0.25, `the flare waits a beat (${earlyFlare.toFixed(2)})`);
    let flare = 0;
    run(eye, 3.1, 3.6, { audio: t => syntheticSyllables(t - 3 + 0.08), each: () => { flare = Math.max(flare, eye.flare); } });
    assert.ok(flare > 0.6, 'then the first word lands');
  }

  /* ---- end of a sentence: a blink ------------------------------------------- */
  {
    const eye = new EyeBehavior();
    run(eye, 0, 3);
    run(eye, 3, 5, { audio: t => syntheticSyllables(t - 3) });
    let blinkDuring = 0;
    run(eye, 5, 5.35, { each: () => { blinkDuring = Math.max(blinkDuring, eye.blink); } });
    let blinkAfter = 0;
    run(eye, 5.35, 6, { each: () => { blinkAfter = Math.max(blinkAfter, eye.blink); } });
    assert.ok(blinkDuring < 0.1, 'no blink in a short pause');
    assert.ok(blinkAfter > 0.9, 'a blink closes the sentence');
  }

  /* ---- hearing you: rings draw in, ripples run inward, then a nod ----------- */
  {
    const eye = new EyeBehavior();
    run(eye, 0, 3);
    let hear = 0;
    let ringMin = 0;
    const radii = [];
    run(eye, 3, 5, {
      mic: t => syntheticSyllables(t - 3),
      each: () => {
        hear = Math.max(hear, eye.hear);
        ringMin = Math.min(ringMin, eye.ring);
        if (eye.ripples[1] > 0.05) radii.push(eye.ripples[0]);
      },
    });
    assert.ok(hear > 0.6, `the eye hears you (${hear.toFixed(2)})`);
    assert.ok(ringMin < -0.3, `your voice draws the rings inward (${ringMin.toFixed(2)})`);
    assert.ok(radii.length > 5 && radii[1] < radii[0], 'ripples for your voice travel inward');
    assert.equal(eye.flare, 0, 'your voice does not flare the corona');

    let lowest = 0;
    let narrowed = 0;
    run(eye, 5, 6.4, { each: () => { lowest = Math.min(lowest, eye.lookY()); narrowed = Math.max(narrowed, eye.blink); } });
    assert.ok(lowest < -0.05, `a nod when you finish (${lowest.toFixed(3)})`);
    assert.ok(narrowed > 0.1 && narrowed < 0.5, 'the eye narrows in the nod without blinking shut');
    run(eye, 6.4, 7);
    assert.ok(Math.abs(eye.lookY()) < 0.02, 'and comes back level');
  }
  {
    // Not in a conversation (no live microphone): your voice is ignored.
    const eye = new EyeBehavior();
    let hear = 0;
    run(eye, 0, 3, { mic: syntheticSyllables, state: { active: false }, each: () => { hear = Math.max(hear, eye.hear); } });
    assert.equal(hear, 0, 'an idle eye does not react to the microphone');
  }
  {
    // While Jasper talks, its own voice in the microphone is not "you".
    const eye = new EyeBehavior();
    let ringMin = 0;
    run(eye, 0, 3, {
      audio: syntheticSyllables, mic: syntheticSyllables,
      each: t => { if (t > 0.5) ringMin = Math.min(ringMin, eye.ring); },
    });
    assert.ok(ringMin > -0.05, `no inward pull while Jasper is the one talking (${ringMin.toFixed(2)})`);
  }

  /* ---- you cut in: Jasper yields ------------------------------------------- */
  {
    const yielded = new EyeBehavior();
    const control = new EyeBehavior();
    const stats = new Map([[yielded, { blink: 0, pupil: 0 }], [control, { blink: 0, pupil: 0 }]]);
    for (const eye of [yielded, control]) {
      run(eye, 0, 3);
      run(eye, 3, 4, { audio: t => syntheticSyllables(t - 3) });
      if (eye === yielded) eye.yieldTurn();
      const stat = stats.get(eye);
      run(eye, 4, 4.4, { each: () => { stat.blink = Math.max(stat.blink, eye.blink); stat.pupil = Math.max(stat.pupil, eye.pupil); } });
    }
    assert.ok(stats.get(yielded).blink > 0.9 && stats.get(control).blink < 0.1, 'an interruption makes the eye blink at once');
    assert.ok(stats.get(yielded).pupil > stats.get(control).pupil + 0.03, 'and the pupil opens wide');

    const idle = new EyeBehavior();
    run(idle, 0, 3);
    idle.yieldTurn();
    let blink = 0;
    run(idle, 3, 3.4, { each: () => { blink = Math.max(blink, idle.blink); } });
    assert.ok(blink < 0.1, 'an interruption signal with nothing to interrupt is ignored');
  }

  /* ---- a glance at something new -------------------------------------------- */
  {
    const eye = new EyeBehavior();
    run(eye, 0, 3);
    eye.glanceAt(-1, 0.15);
    let left = 0;
    run(eye, 3, 3.7, { each: () => { left = Math.min(left, eye.lookX()); } });
    assert.ok(left < -0.08, `the eye looks toward the transcript (${left.toFixed(3)})`);
    run(eye, 3.7, 5);
    assert.ok(Math.abs(eye.lookX()) < 0.02, 'then looks back');
    eye.glanceAt(1, 0);
    let right = 0;
    run(eye, 5, 5.6, { each: () => { right = Math.max(right, eye.lookX()); } });
    assert.ok(right < 0.02, 'a second glance moments later is skipped, so streaming text is not twitchy');
    run(eye, 5.6, 7);
    eye.glanceAt(1, 0);
    run(eye, 7, 7.6, { each: () => { right = Math.max(right, eye.lookX()); } });
    assert.ok(right > 0.08, 'a later one is followed again');
  }

  /* ---- a glance wins over a fidget in progress ------------------------------ */
  {
    random = 0.2; // picks the "look around" fidget, first due at 14.8 s
    const eye = new EyeBehavior();
    run(eye, 0, 15.2);
    eye.glanceAt(0, 1);
    let up = 0;
    run(eye, 15.2, 15.9, { each: () => { up = Math.max(up, eye.lookY()); } });
    assert.ok(up > 0.08, `the glance is followed, not overridden by a fresh fidget (${up.toFixed(3)})`);
    random = 0.5;
  }

  /* ---- left alone, it fidgets ----------------------------------------------- */
  {
    random = 0.2; // picks the "look around" fidget, first due at 14.8 s
    const eye = new EyeBehavior();
    let before = 0;
    run(eye, 0, 14.5, { each: () => { before = Math.max(before, Math.abs(eye.lookX())); } });
    let leftmost = 0;
    let rightmost = 0;
    run(eye, 14.5, 18.5, { each: () => { leftmost = Math.min(leftmost, eye.lookX()); rightmost = Math.max(rightmost, eye.lookX()); } });
    assert.ok(before < 0.03, 'a listening eye stays on you');
    assert.ok(leftmost < -0.07 && rightmost > 0.07, `then takes a slow look around (${leftmost.toFixed(3)}..${rightmost.toFixed(3)})`);

    const busy = new EyeBehavior();
    let wandered = 0;
    run(busy, 0, 18.5, { audio: syntheticSyllables, each: () => { wandered = Math.max(wandered, Math.abs(busy.lookX())); } });
    assert.ok(wandered < 0.07, 'no fidgeting while Jasper is talking');
    random = 0.5;
  }

  /* ---- reduced motion: a steady glow, nothing that moves -------------------- */
  {
    const eye = new EyeBehavior();
    const flare = [];
    let moved = 0;
    eye.wake();
    eye.yieldTurn();
    eye.glanceAt(1, 1);
    run(eye, 0, 6, {
      audio: syntheticSyllables, mic: syntheticSyllables, state: { reducedMotion: true },
      each: t => {
        if (t > 3) flare.push(eye.flare);
        moved = Math.max(moved, Math.abs(eye.lookX()), Math.abs(eye.lookY()), Math.abs(eye.zoom - 1), eye.blink, eye.ripples[1], eye.ripples[3]);
      },
    });
    assert.ok(swing(flare) < 0.02, `no pulsing under reduced motion (${swing(flare).toFixed(3)})`);
    assert.ok(Math.min(...flare) > 0.3, 'but the corona still glows while Jasper speaks');
    assert.equal(moved, 0, 'no glances, pops, blinks or ripples under reduced motion');
  }

  /* ---- signals from the voice services -------------------------------------- */
  {
    const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    let clock = 1000;
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => clock } });
    try {
      const reader = createEyeSignalReader();
      assert.equal(reader.mic(), 0, 'silent until something is published');
      publishMicLevel(0.4);
      assert.equal(reader.mic(), 0.4);
      publishMicLevel(7);
      assert.equal(reader.mic(), 1, 'levels are clamped');
      publishMicLevel(Number.NaN);
      assert.equal(reader.mic(), 0);
      publishMicLevel(0.4);
      clock += 500;
      assert.equal(reader.mic(), 0, 'a reading the service stopped updating is treated as silence');

      assert.equal(reader.takeInterruption(), false);
      publishInterruption();
      const late = createEyeSignalReader();
      assert.equal(reader.takeInterruption(), true, 'each eye sees an interruption once');
      assert.equal(reader.takeInterruption(), false);
      assert.equal(late.takeInterruption(), false, 'an eye created afterwards does not replay it');

      publishInterruption();
      clock += 600;
      assert.equal(reader.takeInterruption(), false, 'an eye that was hidden at the time does not act it out later');
      assert.equal(reader.takeInterruption(), false);
      publishInterruption();
      assert.equal(reader.takeInterruption(), true, 'and still reacts to the next one');
    } finally {
      if (realPerformance) Object.defineProperty(globalThis, 'performance', realPerformance);
    }
  }

  /* ---- the demo patterns ----------------------------------------------------- */
  {
    assert.equal(parseVoiceDemoMode('speaking'), 'speaking');
    assert.equal(parseVoiceDemoMode('conversation'), 'conversation');
    assert.equal(parseVoiceDemoMode('1'), null);
    assert.equal(parseVoiceDemoMode(null), null);
    const peak = (mode, from, to, key) => {
      let best = 0;
      for (let t = from; t < to; t += FRAME) best = Math.max(best, voiceDemoFrame(mode, t)[key]);
      return best;
    };
    assert.ok(peak('speaking', 0, 2, 'voice') > 0.4 && peak('speaking', 0, 60, 'mic') === 0, 'speaking: only Jasper');
    assert.ok(peak('speaking', 4, 5, 'voice') === 0, 'speaking: pauses between sentences');
    assert.ok(peak('conversation', 1.5, 4.5, 'mic') > 0.4 && peak('conversation', 1.5, 4.5, 'voice') === 0, 'conversation: you first');
    assert.ok(peak('conversation', 5.6, 7.6, 'voice') > 0.4 && peak('conversation', 5.6, 7.6, 'mic') === 0, 'conversation: then Jasper');
    assert.ok(peak('conversation', DEMO_INTERRUPT_AT + 0.1, 13.4, 'voice') === 0 && peak('conversation', DEMO_INTERRUPT_AT + 0.1, 13.4, 'mic') > 0.4, 'conversation: you cut in and Jasper stops');
  }
} finally {
  Math.random = realRandom;
}

// The App's speaking label, the orb's voice-active flag and the eye must agree
// on when Jasper is speaking, so they read one shared threshold.
{
  const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const thresholdIn = (file, pattern) => {
    const text = source(file);
    const token = text.match(pattern)?.[1];
    assert.ok(token, `${file}: speaking threshold not found`);
    if (/^[\d.]+$/.test(token)) return Number(token);
    const local = text.match(new RegExp(`const ${token} = ([\\d.]+);`));
    return local ? Number(local[1]) : voiceMeter[token];
  };
  const appThreshold = thresholdIn('App.tsx', /useHeld\(useLiveVoiceLevelAbove\(([\w.]+)\), 400\)/);
  // The orb reads the live level, or a level it is given; both must use the same threshold.
  const orbThreshold = thresholdIn('components/VoiceFirstOrbMode.tsx', /useLiveVoiceLevelAbove\(([\w.]+)\)/);
  const orbGivenThreshold = thresholdIn('components/VoiceFirstOrbMode.tsx', /givenLevel > ([\w.]+), 400\)/);
  assert.equal(orbGivenThreshold, orbThreshold, 'the orb uses one speaking threshold for live and given levels');
  for (const level of [0.03, 0.04, 0.044, 0.05]) {
    const label = level > appThreshold ? 'speaking' : 'listening';
    const orbVoiceActive = level > orbThreshold;
    const eye = new EyeBehavior();
    run(eye, 0, 2, { audio: () => level, state: { mood: label } });
    const eyeMood = eye['lastMood'];
    assert.equal(eyeMood, label, `level ${level}: the App says "${label}" but the eye's mood is "${eyeMood}"`);
    assert.equal(orbVoiceActive, label === 'speaking', `level ${level}: the App says "${label}" but the orb's voice-active flag is ${orbVoiceActive}`);
  }
  assert.equal(typeof voiceMeter.SPEAKING_LEVEL, 'number', 'utils/voiceMeter exports SPEAKING_LEVEL');
  // Waiting for "Hey Jasper" is listening: the dashboard's eyes stay open, as the Orb's does,
  // rather than showing the half-closed sleeping eye.
  const shell = source('components/JasperDashboardShell.tsx');
  assert.match(shell, /const eyeActivity: JarvisOrbActivity = orbActivity === 'sleeping' && isWakeListening \? 'listening' : orbActivity;/, 'dashboard maps wake listening to an open eye');
  assert.match(shell, /<JarvisOrb[\s\S]*?activity=\{eyeActivity\}/, 'the Home eye uses the wake-aware mood');
  assert.match(shell, /<RealisticEyeCSS state=\{DOCK_EYE_STATE\[eyeActivity\]\}/, 'the voice dock eye uses the wake-aware mood');
  const orb = source('components/VoiceFirstOrbMode.tsx');
  assert.match(orb, /activity === 'sleeping' && !micActive && !isWakeListening\s*\?\s*'sleeping'/, 'Orb mode only sleeps when not waiting for the wake word');
  for (const file of ['App.tsx', 'components/VoiceFirstOrbMode.tsx', 'components/eyeBehavior.ts']) {
    assert.match(source(file), /import \{[^}]*\bSPEAKING_LEVEL\b[^}]*\} from '\.\.?\/utils\/voiceMeter(\.ts)?'/, `${file} imports the shared SPEAKING_LEVEL`);
  }
  assert.equal(appThreshold, voiceMeter.SPEAKING_LEVEL);
  assert.equal(orbThreshold, voiceMeter.SPEAKING_LEVEL);
  assert.match(source('components/eyeBehavior.ts'), /new LoudnessEnvelope\(SPEAKING_LEVEL,/);
}

console.log('eye behavior smoke passed.');
