// Jasper's standing assistant rules (when to interrupt, verify before telling,
// preparation is not permission, ...) live in the base prompt. Every voice
// profile that talks to the user must carry them, and the create_notification
// tool must repeat the interruption test where the model decides to alert.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const bundled = await build({
  entryPoints: [new URL('constants.ts', root).pathname],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});
const constants = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

const HEADING = "HOW TO BE THE USER'S ASSISTANT";
const RULES = [
  'Learn what matters.',
  'Know when to interrupt.',
  'Verify before you tell.',
  'Make progress without supervision.',
  'Follow up honestly.',
  'Preparation is not permission.',
  'Talk so they can act.',
];

const base = constants.SYSTEM_INSTRUCTION;
assert.ok(base.includes(HEADING), 'the base prompt has the standing assistant rules');
let previous = base.indexOf(HEADING);
RULES.forEach((rule, index) => {
  const at = base.indexOf(`${index + 1}. **${rule}**`);
  assert.ok(at > previous, `rule ${index + 1} (${rule}) is present and in order`);
  previous = at;
});
assert.match(base, /latest correction wins/i, 'corrections replace older memories');
assert.match(base, /is it specifically relevant to this user, is it new and verified/i, 'the interruption test is spelled out');
assert.match(base, /stable \\?`?dedupeKey/i, 'alerts carry a dedupe key so they are not repeated');
assert.match(base, /what you found, what you inferred, and what you could not verify/i, 'found / inferred / could not verify');
assert.match(base, /a cart is not an order, a staged draft is not a sent message/i, 'preparation is never reported as done');
assert.match(base, /never ask for passwords or keys in chat/i, 'no secrets in chat');

// The pickable profiles; the stream answer voice is kept separately and only
// reads lines the host already approved.
const talking = constants.VOICE_PROFILES;
assert.ok(talking.length >= 5, 'every conversational voice profile is checked');
for (const profile of talking) {
  assert.ok(profile.systemInstruction.includes(base), `${profile.id} layers on the base prompt and its assistant rules`);
}

const jarvisService = readFileSync(new URL('services/jarvisService.ts', root), 'utf8');
assert.match(
  jarvisService,
  /For create_notification: exact sentence Jasper should speak[^']*what changed, why it matters, and what the user can do next\. Only create one that is specifically relevant to the user, new, verified, and useful to know now/,
  'the alert tool repeats the interruption test where the model decides to speak up',
);

console.log(`Assistant principles smoke passed (${talking.length} voice profiles carry the rules).`);
