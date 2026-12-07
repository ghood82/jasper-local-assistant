import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const modelAccessSource = await fs.readFile(path.join(projectRoot, 'components', 'AiProviderSetupPanel.tsx'), 'utf8');
const setupWizardSource = await fs.readFile(path.join(projectRoot, 'components', 'FirstRunSetupWizard.tsx'), 'utf8');

assert.match(
  modelAccessSource,
  /only need OpenAI[\s\S]*or[\s\S]*Gemini/i,
  'Model Access should tell users that one core API key is required.',
);
assert.match(
  modelAccessSource,
  /first-party CLI credential reuse/i,
  'Model Access should expose first-party CLI credential reuse as a setup route.',
);
assert.match(
  modelAccessSource,
  /OAuth\/device-code login/i,
  'Model Access should expose OAuth/device-code login as a provider route option.',
);
assert.match(
  modelAccessSource,
  /OpenAI-compatible base URL \+ key \+ model routing/i,
  'Model Access should expose OpenAI-compatible routing as an advanced route option.',
);
assert.match(
  modelAccessSource,
  /When multiple providers are connected, Jasper routes each workflow through its selected provider/i,
  'Model Access should explain how multiple AI providers are routed.',
);
assert.match(
  modelAccessSource,
  /accessProviderBadgeLabel/,
  'Model Access should distinguish signed-in local sessions from merely installed CLIs.',
);
assert.match(
  modelAccessSource,
  /Advanced — local models/i,
  'Model Access should render OpenAI-compatible routing fields.',
);
assert.match(
  modelAccessSource,
  /http:\/\/127\.0\.0\.1:11434\/v1/i,
  'OpenAI-compatible routing should ask for a base URL.',
);
assert.match(
  modelAccessSource,
  /does not include a shared model account/i,
  'Model Access should make clear Jasper does not ship a shared model account.',
);
assert.match(
  modelAccessSource,
  /does not automate consumer AI web sessions/i,
  'Model Access should reject consumer AI web-session automation.',
);
assert.match(
  modelAccessSource,
  /route\.policyNote/i,
  'Provider route policy notes should be visible in the UI.',
);
assert.match(
  modelAccessSource,
  /first-party CLI credential reuse/i,
  'Provider Access Routes should describe supported first-party CLI credential reuse routes.',
);
assert.match(
  modelAccessSource,
  /Llama with Ollama/i,
  'Model Access should include an Ollama/Llama local preset.',
);
assert.match(
  modelAccessSource,
  /LM Studio/i,
  'Model Access should include an LM Studio local preset.',
);
assert.match(
  modelAccessSource,
  /OpenAI-compatible/i,
  'Model Access should explain OpenAI-compatible local endpoint routing.',
);
assert.match(
  setupWizardSource,
  /Choose at least one required AI API provider and save access here/i,
  'First-run setup should make one core API provider required.',
);
assert.match(
  setupWizardSource,
  /saveAiAccess\(aiSetupMode\)/i,
  'First-run setup should include a direct save action for selected AI access.',
);
assert.match(
  setupWizardSource,
  /Gemini API key/i,
  'First-run setup should include a direct Gemini key field.',
);
assert.match(
  setupWizardSource,
  /Required API role/i,
  'First-run setup should explain what the required API powers.',
);
assert.match(
  setupWizardSource,
  /Use existing Codex login/i,
  'First-run setup should expose existing Codex login reuse.',
);
assert.match(
  setupWizardSource,
  /Use existing Claude login/i,
  'First-run setup should expose existing Claude login reuse.',
);
assert.match(
  setupWizardSource,
  /API cost calculator/i,
  'First-run setup should include a cost calculator.',
);
assert.match(
  setupWizardSource,
  /estimatedMonthlyCost/i,
  'First-run setup should calculate an estimated monthly cost.',
);
assert.match(
  setupWizardSource,
  /OpenAI-compatible setup needs a base URL and text model/i,
  'First-run setup should validate OpenAI-compatible routing fields.',
);
assert.match(
  setupWizardSource,
  /OAuth\/device-code login is still planned/i,
  'First-run setup should keep OAuth/device-code login marked as planned.',
);

console.log('Provider access UI smoke checks passed.');
