import fs from 'node:fs';
import path from 'node:path';

const appPath = path.resolve('App.tsx');
const servicePath = path.resolve('services/jarvisService.ts');
const appSource = fs.readFileSync(appPath, 'utf8');
const serviceSource = fs.readFileSync(servicePath, 'utf8');

const outputStart = serviceSource.indexOf('const outputTranscription = message.serverContent?.outputTranscription?.text;');
const outputEnd = serviceSource.indexOf('// 2. Handle Audio', outputStart);
if (outputStart === -1 || outputEnd === -1) {
  throw new Error('Could not locate Google Live output transcription handling.');
}

const outputBlock = serviceSource.slice(outputStart, outputEnd);
if (!/if\s*\(\s*this\.transcriptionOnly\s*\)/.test(outputBlock)) {
  throw new Error('Hybrid transcription-only sessions must suppress Live assistant output transcripts.');
}

if (!/suppressed_live_output_transcript/.test(outputBlock)) {
  throw new Error('Suppressed Live assistant output transcripts must be logged for hybrid diagnosis.');
}

const turnCompleteStart = serviceSource.indexOf('if (message.serverContent?.turnComplete)');
const turnCompleteEnd = serviceSource.indexOf('// 4. Handle Tool Calls', turnCompleteStart);
if (turnCompleteStart === -1 || turnCompleteEnd === -1) {
  throw new Error('Could not locate Google Live turnComplete handling.');
}

const turnCompleteBlock = serviceSource.slice(turnCompleteStart, turnCompleteEnd);
if (!/if\s*\(\s*this\.transcriptionOnly\s*\)/.test(turnCompleteBlock) || !/transcription_turn_complete/.test(turnCompleteBlock)) {
  throw new Error('Hybrid transcription-only turns must not flush ElevenLabs or mark assistant speech pending.');
}

if (!/hybridBrainCurrentRequestRef/.test(appSource) || !/gemini_hybrid:duplicate_skipped/.test(appSource)) {
  throw new Error('Gemini 3.5 hybrid brain must de-duplicate active and recent transcript fragments.');
}

if (!/extractGeminiBrainModelParts/.test(appSource)) {
  throw new Error('Gemini 3.5 hybrid tool loop must preserve model response parts for thought signatures.');
}

if (/const modelParts = functionCalls\.map/.test(appSource)) {
  throw new Error('Gemini 3.5 hybrid tool loop must not rebuild functionCall parts and drop thought signatures.');
}

if (!/part\.thoughtSignature = call\.thoughtSignature/.test(appSource) || !/call\.thought_signature/.test(appSource)) {
  throw new Error('Gemini 3.5 hybrid fallback must preserve thought signatures when direct calls expose them.');
}

if (/Gemini 3\.5 failed:/.test(appSource) || /speakAssistantText\(\s*spokenError/.test(appSource)) {
  throw new Error('Raw Gemini 3.5 failure details must not be spoken through ElevenLabs.');
}

console.log('Gemini hybrid routing smoke checks passed.');
