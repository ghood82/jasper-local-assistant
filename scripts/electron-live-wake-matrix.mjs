#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';

const timeoutMs = 45000;
const humanInput = process.argv.includes('--human');
const fakeInput = process.argv.includes('--fake-device');
const requestedCase = process.argv.find(argument => argument.startsWith('--case='))?.slice('--case='.length) || '';
const userDataDir = mkdtempSync(join(tmpdir(), 'jasper-live-wake-'));
const fixtureDir = mkdtempSync(join(tmpdir(), 'jasper-live-wake-fixtures-'));
const allCases = [
  {
    id: 'inline-command',
    source: 'inline',
    hasCommand: true,
    utterances: [{ text: 'Hey Jasper, what is two plus two?', delayMs: 0 }],
  },
  {
    id: 'paused-followup',
    source: 'followup',
    hasCommand: true,
    utterances: [
      { text: 'Hey Jasper', delayMs: 0 },
      { text: 'what is three plus three?', delayMs: 650 },
    ],
  },
  {
    id: 'bare-wake',
    source: 'grace_expired',
    hasCommand: false,
    utterances: [{ text: 'Hey Jasper', delayMs: 0 }],
  },
];
const cases = requestedCase ? allCases.filter(testCase => testCase.id === requestedCase) : allCases;

if (requestedCase && cases.length === 0) {
  throw new Error(`Unknown wake case: ${requestedCase}`);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function waitForEnter() {
  return new Promise(resolve => {
    process.stdin.resume();
    process.stdin.once('data', () => {
      process.stdin.pause();
      resolve();
    });
  });
}

function speechPcm(text, id) {
  const audioPath = join(fixtureDir, `${id}.aiff`);
  execFileSync('/usr/bin/say', ['-v', 'Samantha', '-r', '145', '-o', audioPath, text], { stdio: ['ignore', 'ignore', 'pipe'] });
  return execFileSync('/opt/homebrew/bin/ffmpeg', [
    '-v', 'error', '-i', audioPath, '-f', 's16le', '-ar', '48000', '-ac', '1', 'pipe:1',
  ], { encoding: null, maxBuffer: 32 * 1024 * 1024 });
}

function fakeMicFixture(testCase) {
  const chunks = [Buffer.alloc(20 * 48000 * 2)];
  testCase.utterances.forEach((utterance, index) => {
    if (utterance.delayMs) chunks.push(Buffer.alloc(Math.round(48000 * 2 * utterance.delayMs / 1000)));
    chunks.push(speechPcm(utterance.text, `${testCase.id}-${index}`));
  });
  chunks.push(Buffer.alloc(10 * 48000 * 2));
  const wavPath = join(fixtureDir, `${testCase.id}.wav`);
  execFileSync('/opt/homebrew/bin/ffmpeg', [
    '-v', 'error', '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', 'pipe:0', '-y', wavPath,
  ], { input: Buffer.concat(chunks), stdio: ['pipe', 'ignore', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  return wavPath;
}

async function launchPreparedApp(fakeWavPath = '') {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      JASPER_ALPHA_USER_DATA_DIR: userDataDir,
      JASPER_AGENT_PORT: '8899',
      JASPER_ALPHA_UI_PORT: '0',
      JASPER_AI_PROVIDER: 'openai',
    },
  });
  if (fakeWavPath) {
    const wavBase64 = readFileSync(fakeWavPath).toString('base64');
    await app.context().addInitScript(({ audioBase64 }) => {
      const originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (!constraints?.audio) return originalGetUserMedia(constraints);
        const bytes = Uint8Array.from(atob(audioBase64), character => character.charCodeAt(0));
        const audioContext = new AudioContext({ sampleRate: 48000 });
        const destination = audioContext.createMediaStreamDestination();
        const audioBuffer = await audioContext.decodeAudioData(bytes.buffer.slice(0));
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(destination);
        source.start();
        globalThis.__jasperWakeFixtureNodes = globalThis.__jasperWakeFixtureNodes || [];
        globalThis.__jasperWakeFixtureNodes.push({ audioContext, destination, source });
        return destination.stream;
      };
    }, { audioBase64: wavBase64 });
  }
  await app.context().addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    localStorage.setItem('jasper-voice-provider-mode', 'openai-realtime');
    localStorage.setItem('jasper-openai-realtime-model-v1', 'gpt-realtime-2.1');
    localStorage.setItem('jasper-openai-realtime-reasoning-v1', 'low');
    localStorage.removeItem('jasper-diagnostics-log');
  });
  const page = await app.firstWindow();
  const origin = new URL(page.url()).origin;
  await app.context().grantPermissions(['microphone'], { origin });
  await page.getByRole('heading', { level: 1, name: 'Your day, ready when you are' }).waitFor({ state: 'visible', timeout: timeoutMs });
  return { app, page };
}

async function armHandsFree(page) {
  const stop = page.getByRole('button', { name: 'Stop voice session' });
  if (await stop.isVisible().catch(() => false)) {
    await stop.click();
    await page.getByRole('button', { name: 'Start voice session' }).waitFor({ state: 'visible', timeout: timeoutMs });
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Voice', exact: true }).click();
  const turnOn = page.getByRole('button', { name: 'Turn hands-free listening on' });
  const turnOff = page.getByRole('button', { name: 'Turn hands-free listening off' });
  if (await turnOn.isVisible().catch(() => false)) await turnOn.click();
  await turnOff.waitFor({ state: 'visible', timeout: timeoutMs });
  await page.getByText("Listening for 'Hey Jasper'", { exact: true }).waitFor({ state: 'visible', timeout: timeoutMs });
}

async function runCase(page, testCase) {
  await armHandsFree(page);
  if (humanInput) {
    console.log(`READY ${testCase.id}: ${testCase.utterances.map(item => item.text).join(' / ')}`);
    await waitForEnter();
  }
  const startedAt = Date.now();
  if (!humanInput && !fakeInput) {
    for (const utterance of testCase.utterances) {
      if (utterance.delayMs) await sleep(utterance.delayMs);
      execFileSync('/usr/bin/say', ['-v', 'Samantha', '-r', '145', utterance.text], { stdio: 'ignore' });
    }
  }
  await page.waitForFunction(
    ({ startedAt, source, hasCommand }) => {
      const entries = JSON.parse(localStorage.getItem('jasper-diagnostics-log') || '[]');
      return entries.some(entry => (
        entry.event === 'voice:wake_handoff_ready'
        && Date.parse(entry.ts) >= startedAt
        && entry.details?.source === source
        && Boolean(entry.details?.hasCommand) === hasCommand
      ));
    },
    { startedAt, source: testCase.source, hasCommand: testCase.hasCommand },
    { timeout: timeoutMs },
  );
  const entry = await page.evaluate(({ startedAt, source, hasCommand }) => {
    const entries = JSON.parse(localStorage.getItem('jasper-diagnostics-log') || '[]');
    return entries.find(candidate => (
      candidate.event === 'voice:wake_handoff_ready'
      && Date.parse(candidate.ts) >= startedAt
      && candidate.details?.source === source
      && Boolean(candidate.details?.hasCommand) === hasCommand
    ));
  }, { startedAt, source: testCase.source, hasCommand: testCase.hasCommand });
  return {
    id: testCase.id,
    pass: Boolean(entry),
    source: entry?.details?.source || '',
    hasCommand: Boolean(entry?.details?.hasCommand),
    acousticStartToReadyMs: entry ? Date.parse(entry.ts) - startedAt : null,
    wakeElapsedMs: entry?.details?.wakeElapsedMs ?? null,
  };
}

async function main() {
  const results = [];
  try {
    if (fakeInput) {
      for (const testCase of cases) {
        const wavPath = fakeMicFixture(testCase);
        const { app, page } = await launchPreparedApp(wavPath);
        try {
          const result = await runCase(page, testCase);
          results.push(result);
          console.log(`WAKE ${testCase.id}: PASS source=${result.source} ready=${result.acousticStartToReadyMs}ms`);
        } catch (error) {
          results.push({ id: testCase.id, pass: false, error: error.message });
          console.log(`WAKE ${testCase.id}: FAIL ${error.message}`);
        } finally {
          await app.close();
        }
      }
    } else {
      const { app, page } = await launchPreparedApp();
      try {
        for (const testCase of cases) {
          try {
            const result = await runCase(page, testCase);
            results.push(result);
            console.log(`WAKE ${testCase.id}: PASS source=${result.source} ready=${result.acousticStartToReadyMs}ms`);
          } catch (error) {
            results.push({ id: testCase.id, pass: false, error: error.message });
            console.log(`WAKE ${testCase.id}: FAIL ${error.message}`);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    input: humanInput
      ? 'human speech through Electron default microphone capture'
      : fakeInput
        ? 'recorded speech injected through the Electron browser microphone MediaStream'
        : 'macOS say through the default output device into Electron default microphone capture',
    model: 'gpt-realtime-2.1',
    reasoningEffort: 'low',
    results,
    pass: results.length === cases.length && results.every(result => result.pass),
  };
  mkdirSync('bench-results', { recursive: true });
  const path = `bench-results/electron-live-wake-${report.generatedAt.replace(/[:.]/g, '-')}.json`;
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved ${path}`);
  console.log(`OVERALL ${report.pass ? 'PASS' : 'FAIL'}`);
  if (!report.pass) process.exitCode = 2;
}

main().catch(error => {
  console.error(`Live wake matrix failed: ${error.message}`);
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(fixtureDir, { recursive: true, force: true });
  process.exit(1);
});
