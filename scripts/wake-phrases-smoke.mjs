import assert from 'node:assert/strict';
import {
  commandAfterWakeMatch,
  findWakeMatch,
  hasExplicitSleepCommand,
  normalizeVoiceCommand,
} from '../utils/wakePhrases.js';

const cases = [
  {
    text: 'Hey Jasper, wake up.',
    detected: true,
    reason: 'explicit',
    command: '',
  },
  {
    text: 'good morning, wake up',
    detected: true,
    reason: 'explicit',
    command: '',
  },
  {
    text: 'Jasper good morning wake up',
    detected: true,
    reason: 'explicit',
    command: '',
  },
  {
    text: 'wake up Jasper what is going on',
    detected: true,
    reason: 'explicit',
    command: 'what is going on',
  },
  {
    text: 'ok Jasper please read my calendar',
    detected: true,
    reason: 'explicit',
    command: 'read my calendar',
  },
  {
    text: 'can you Hey Ja sper.',
    detected: true,
    reason: 'explicit',
    command: '',
  },
  {
    text: 'Hey Ja sper create a tetris game',
    detected: true,
    reason: 'explicit',
    command: 'create a tetris game',
  },
  {
    text: 'background conversation without the name',
    detected: false,
    reason: 'explicit',
    command: '',
  },
  {
    // "ok jasper" must not match inside "book jasper".
    text: 'I will book Jasper for lunch',
    detected: false,
    reason: 'explicit',
    command: '',
  },
  {
    // "hey jasper" must not match inside "hey jaspersons".
    text: 'whatever, hey Jaspersons are here',
    detected: false,
    reason: 'explicit',
    command: '',
  },
  {
    text: 'Sure. Hey Jasper, open my notes',
    detected: true,
    reason: 'explicit',
    command: 'open my notes',
  },
];

assert.equal(normalizeVoiceCommand('Okay, JASPER!!!'), 'ok jasper');

for (const testCase of cases) {
  const match = findWakeMatch(testCase.text);
  assert.equal(match.detected, testCase.detected, `${testCase.text}: detected`);
  assert.equal(match.reason, testCase.reason, `${testCase.text}: reason`);
  assert.equal(commandAfterWakeMatch(testCase.text, match), testCase.command, `${testCase.text}: command`);
}

const sleepCases = [
  ['go to sleep', true],
  ['Jasper go to sleep', true],
  ['Hey Jasper, stop listening please', true],
  ['Jasper stop', true],
  ['could you disconnect please', true],
  ['The video said goodbye and then kept playing', false],
  ['Can you tell me what disconnect means?', false],
  ['Jasper stop the intro song', false],
  ['How many do you want? I only need one. All these rolling chests are on clearance right now. Temu is offering a huge discount.', false],
];

for (const [text, expected] of sleepCases) {
  assert.equal(hasExplicitSleepCommand(text), expected, `${text}: sleep command`);
}

console.log(`wake phrase smoke passed (${cases.length} cases)`);
