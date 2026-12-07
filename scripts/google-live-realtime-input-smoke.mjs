import fs from 'node:fs';
import path from 'node:path';

const servicePath = path.resolve('services/jarvisService.ts');
const source = fs.readFileSync(servicePath, 'utf8');

const deprecatedRealtimeMediaPattern = /sendRealtimeInput(?:Safely)?\s*\([^;]*\{\s*media\s*:/gs;
if (deprecatedRealtimeMediaPattern.test(source)) {
  throw new Error('Google Live realtime input still sends deprecated media payloads. Use audio/video/text fields instead.');
}

if (!/\{\s*audio:\s*pcmBlob\s*\}/.test(source)) {
  throw new Error('Google Live microphone frames must be sent with the audio field.');
}

if (!/sendRealtimeInput\(\s*\{\s*video:\s*\{/s.test(source)) {
  throw new Error('Google Live video frames must be sent with the video field.');
}

console.log('Google Live realtime input smoke checks passed.');
