import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { buildProviderAccessRegistry } from '../server/providerAccessRegistry.mjs';

// Exercise the real runtime helpers with fake environment and transport. Do not
// import the local agent, start it, load its credentials, or call a provider.
const source = await fs.readFile(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
const ast = ts.createSourceFile('localAgent.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const names = ['isLoopbackHost', 'normalizeOpenAICompatibleBaseUrl', 'currentOpenAIBaseUrl', 'currentOpenAITextModel', 'currentOpenAIImageModel', 'currentOpenAIRealtimeModel', 'requireOpenAIKey', 'openAIJson', 'normalizeOpenAIModelName', 'normalizeProviderSettings', 'applyProviderSettingEnvValue', 'applyProviderSettingsToEnv', 'saveProviderCredentialNow', 'loadProviderCredentialsIntoEnv', 'getProviderClientConfig', 'providerSettingsForStatus', 'serializeProviderSetup', 'saveProviderCredential', 'routedBrainStatus', 'providerCredentialsStatus'];
const helpers = names.map(name => {
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert(declaration, `runtime helper exists: ${name}`);
  return declaration.getText(ast);
}).join('\n');
const requests = [];
const context = vm.createContext({
  process: { env: { OPENAI_API_KEY: 'fake-test-key' } },
  URL, AbortController, setTimeout, clearTimeout, structuredClone,
  DEFAULT_OPENAI_BASE_URL: 'https://api.openai.com/v1',
  OPENAI_REALTIME_MODEL: 'default-realtime', OPENAI_TEXT_MODEL: 'default-text', OPENAI_IMAGE_MODEL: 'default-image', OPENAI_REQUEST_TIMEOUT_MS: 1000,
  fetch: async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ ok: true }) };
  },
});
vm.runInContext('let providerSetupTail = Promise.resolve();\n' + helpers, context);
assert.equal(context.currentOpenAIBaseUrl(), 'https://api.openai.com/v1');
context.process.env.OPENAI_BASE_URL = 'http://127.0.0.1:11434/v1/';
context.process.env.OPENAI_TEXT_MODEL = 'local-text-model';
context.process.env.OPENAI_IMAGE_MODEL = 'compatible-image';
assert.equal(context.currentOpenAIBaseUrl(), 'http://127.0.0.1:11434/v1');
assert.equal(context.currentOpenAITextModel(), 'local-text-model');
assert.equal(context.currentOpenAIImageModel(), 'compatible-image');
await context.openAIJson('responses', { model: context.currentOpenAITextModel() }, { 'OpenAI-Safety-Identifier': 'fake-id' });
assert.equal(requests[0].url, 'http://127.0.0.1:11434/v1/responses');
assert.equal(requests[0].options.headers['OpenAI-Safety-Identifier'], 'fake-id');
assert.equal(JSON.parse(requests[0].options.body).model, 'local-text-model');
for (const url of ['http://remote.example/v1', 'https://user:pass@provider.example/v1', 'file:///tmp/model']) {
  assert.throws(() => context.normalizeOpenAICompatibleBaseUrl(url));
}
const registry = await buildProviderAccessRegistry({ providerStatuses: [{ id: 'openai', configured: false, settings: { compatibleRoutingConfigured: true } }] });
assert.equal(registry.providers.find(provider => provider.id === 'openai').routes.find(route => route.type === 'compatible-api').status, 'ready');
console.log('OpenAI-compatible runtime routing checks passed.');

// Execute the real save handler with in-memory persistence and credential stubs.
// No local-agent startup, Keychain or external request is involved.
let persisted = { openai: { baseUrl: 'https://compatible.example/v1', textModel: 'custom-text', imageModel: 'custom-image' } };
const savedKeys = [];
context.PROVIDER_SETTING_ENV_DEFAULTS = {};
context.providerDefinition = () => ({ id: 'openai', label: 'OpenAI' });
context.readProviderSettingsFile = async () => structuredClone(persisted);
context.writeProviderSettingsFile = async next => { persisted = structuredClone(next); };
context.providerCredentialStoreMode = () => 'fixture';
context.saveStoredProviderCredential = async (_definition, key) => {
  assert.equal(persisted.openai.credentialUpdatePending, true, 'Replacement must be pending before writing a new credential.');
  assert.equal(context.process.env.OPENAI_API_KEY, 'fake-test-key', 'The running helper keeps its old key until routing and storage commit.');
  savedKeys.push(key);
};
context.setProviderEnvValue = (_definition, key) => { context.process.env.OPENAI_API_KEY = key; };
const actualProviderCredentialsStatus = context.providerCredentialsStatus;
context.providerCredentialsStatus = async () => ({ providers: [], store: {} });
await context.saveProviderCredentialNow({ provider: 'openai', apiKey: 'new-cloud-key', settings: { baseUrl: '', textModel: '', imageModel: '', realtimeModel: '' } });
assert.equal(context.currentOpenAIBaseUrl(), 'https://api.openai.com/v1');
assert.equal(context.currentOpenAITextModel(), 'default-text');
assert.equal(persisted.openai.baseUrl, '');
assert.equal(persisted.openai.credentialUpdatePending, false);
assert.equal(persisted.openai.imageModel, '');
assert.deepEqual(savedKeys, ['new-cloud-key']);
context.PROVIDER_SETTING_ENV_DEFAULTS.OPENAI_BASE_URL = 'https://managed.example/v1';
await assert.rejects(context.saveProviderCredentialNow({ provider: 'openai', apiKey: 'never-saved', settings: { baseUrl: '' } }), /managed by this helper environment/);
assert.deepEqual(savedKeys, ['new-cloud-key']);
context.PROVIDER_SETTING_ENV_DEFAULTS = {};
context.writeProviderSettingsFile = async () => { throw new Error('synthetic settings failure'); };
await assert.rejects(context.saveProviderCredentialNow({ provider: 'openai', apiKey: 'never-saved', settings: { baseUrl: '' } }), /synthetic settings failure/);
assert.deepEqual(savedKeys, ['new-cloud-key']);
console.log('OpenAI credential replacement and routing-reset checks passed.');

context.writeProviderSettingsFile = async next => { persisted = structuredClone(next); };
persisted = { openai: { baseUrl: 'https://original.example/v1', textModel: 'original-text' } };
context.applyProviderSettingsToEnv(persisted);
context.saveStoredProviderCredential = async () => { throw new Error('synthetic credential failure'); };
await assert.rejects(context.saveProviderCredentialNow({ provider: 'openai', apiKey: 'not-saved', settings: { baseUrl: '', textModel: '' } }), /Credential replacement did not finish/);
assert.equal(context.currentOpenAIBaseUrl(), 'https://original.example/v1');
assert.equal(persisted.openai.credentialUpdatePending, true);
context.applyProviderSettingsToEnv(persisted);
assert.equal(context.currentOpenAIBaseUrl(), 'https://original.example/v1', 'Other provider saves must preserve the old running pair while replacement is pending.');
await assert.rejects(context.saveProviderCredentialNow({ provider: 'openai', settings: { textModel: 'must-not-unblock' } }), /Save the key again/);
context.PROVIDER_CREDENTIAL_DEFINITIONS = { openai: { id: 'openai', envKeys: ['OPENAI_API_KEY'] } };
context.envValueForProvider = () => context.process.env.OPENAI_API_KEY;
context.readStoredProviderCredential = async () => assert.fail('An interrupted replacement must not reload a stored key');
await context.loadProviderCredentialsIntoEnv();
assert.equal(context.process.env.OPENAI_API_KEY, 'new-cloud-key');
console.log('Interrupted replacement keeps existing runtime access and never reloads ambiguous stored credentials.');

context.providerDefinition = () => ({ id: 'openai', label: 'OpenAI', clientReadable: true });
assert.equal((await context.getProviderClientConfig({ provider: 'openai' })).apiKey, 'new-cloud-key');
delete context.process.env.OPENAI_API_KEY;
await context.loadProviderCredentialsIntoEnv();
assert.equal((await context.getProviderClientConfig({ provider: 'openai' })).configured, false);
let unblock;
let firstStarted;
const started = new Promise(resolve => { firstStarted = resolve; });
const blocked = new Promise(resolve => { unblock = resolve; });
const order = [];
context.saveStoredProviderCredential = async (_definition, key) => {
  order.push(key);
  if (key === 'key-a') { firstStarted(); await blocked; }
};
const a = context.saveProviderCredential({ provider: 'openai', apiKey: 'key-a', settings: { baseUrl: '' } });
await started;
const b = context.saveProviderCredential({ provider: 'openai', apiKey: 'key-b', settings: { baseUrl: 'https://second.example/v1' } });
await new Promise(resolve => setTimeout(resolve, 0));
assert.deepEqual(order, ['key-a']);
unblock();
await Promise.all([a, b]);
assert.deepEqual(order, ['key-a', 'key-b']);
assert.equal(context.currentOpenAIBaseUrl(), 'https://second.example/v1');
assert.equal(context.process.env.OPENAI_API_KEY, 'key-b');
assert.equal(persisted.openai.credentialUpdatePending, false);
console.log('Concurrent credential replacements serialize and retain the matching endpoint/key.');

// Explicit empty settings work through the supported aliases too.
for (const names of [['textModel', 'imageModel', 'realtimeModel', 'realtimeReasoningEffort'], ['text_model', 'image_model', 'realtime_model', 'realtime_reasoning_effort']]) {
  const normalized = context.normalizeProviderSettings('openai', Object.fromEntries(names.map(name => [name, ''])));
  assert.deepEqual(JSON.parse(JSON.stringify(normalized)), { textModel: '', imageModel: '', realtimeModel: '', realtimeReasoningEffort: '' });
}
// The effective route includes environment-managed settings, not just disk configuration.
assert.match(source, /openaiCompatibleEndpoint: currentOpenAIBaseUrl\(\) !==/);
assert.match(source, /openaiBaseUrl: currentOpenAIBaseUrl\(\)/);
context.PROVIDER_SETTING_ENV_DEFAULTS = { OPENAI_BASE_URL: 'https://managed.example/v1' };
context.process.env.OPENAI_BASE_URL = 'https://managed.example/v1';
await context.loadProviderCredentialsIntoEnv();
assert.equal(context.currentOpenAIBaseUrl(), 'https://managed.example/v1');
console.log('Alias resets and environment-owned effective route checks passed.');

context.providerCredentialStoreInfo = () => ({ mode: 'fixture', label: 'Fixture store' });
context.localAgentSecurity = { status: () => ({ killSwitch: true }) };
context.buildProviderAccessRegistry = buildProviderAccessRegistry;
context.commandExists = async () => false;
context.modelRouter = { routeFor: async () => ({ provider: 'chatgpt-subscription', model: 'default' }) };
context.localAccountAuthMonitor = { status: async () => [] };
context.providerCredentialEnvSources = new Map([['openai', 'macos-keychain']]);
persisted.openai.credentialUpdatePending = true;
let providerStatus = await actualProviderCredentialsStatus();
assert.equal(providerStatus.providers[0].configured, true);
assert.equal(providerStatus.providers[0].source, 'macos-keychain');
assert.match(providerStatus.providers[0].sourceLabel, /existing runtime access/);
assert.equal(providerStatus.cliAuthAllowed, false);
assert.equal(providerStatus.routedBrain.configured, false);
context.localAccountAuthMonitor = { status: async () => ({ 'codex-cli': { installed: true, signedIn: true, statusChecked: true } }) };
assert.equal((await actualProviderCredentialsStatus()).routedBrain.configured, true);
delete context.process.env.OPENAI_API_KEY;
providerStatus = await actualProviderCredentialsStatus();
assert.equal(providerStatus.providers[0].configured, false);
assert.match(providerStatus.providers[0].sourceLabel, /remove saved setup in Model Access/);
console.log('Pending replacement status truthfully separates existing runtime access and unavailable stored access.');

context.process.env.ELEVENLABS_VOICE_ID = 'existing-voice';
context.applyProviderSettingsToEnv({ elevenlabs: { voiceId: 'pending-voice', credentialUpdatePending: true } });
assert.equal(context.process.env.ELEVENLABS_VOICE_ID, 'existing-voice');

context.process.env.OPENAI_BASE_URL = 'https://api.openai.com/v1';
providerStatus = await actualProviderCredentialsStatus();
assert.equal(providerStatus.providers[0].settings.baseUrl, '');
assert.equal(providerStatus.providers[0].settings.compatibleRoutingConfigured, false);
assert.equal(providerStatus.providers[0].settings.effectiveBaseUrl, 'https://api.openai.com/v1');
context.PROVIDER_SETTING_ENV_DEFAULTS = {};
context.setProviderEnvValue({}, 'fake-test-key');
let settingsWrites = 0; let replaced = false;
context.writeProviderSettingsFile = async next => { if (++settingsWrites === 2) throw new Error('finalize failed'); persisted = structuredClone(next); };
context.saveStoredProviderCredential = async () => { replaced = true; };
await assert.rejects(context.saveProviderCredentialNow({ provider: 'openai', apiKey: 'new-stored', settings: { baseUrl: '' } }), /stored key was replaced.*setup record is incomplete/);
assert.equal(replaced, true);
assert.equal(persisted.openai.credentialUpdatePending, true);
assert.equal(context.process.env.OPENAI_API_KEY, 'fake-test-key');
console.log('Cloud-default pending route and post-key-write failure disclosure passed.');

// Settings sends '' for a cleared voice field; saving must clear it, not keep the old ID.
context.providerDefinition = () => ({ id: 'elevenlabs', label: 'ElevenLabs' });
context.writeProviderSettingsFile = async next => { persisted = structuredClone(next); };
persisted = { elevenlabs: { voiceId: 'main-voice', spamCallerVoiceId: 'spam-voice' } };
context.process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID = 'spam-voice';
await context.saveProviderCredentialNow({ provider: 'elevenlabs', apiKey: '', settings: { voiceId: 'main-voice', spamCallerVoiceId: '' } });
assert.equal(persisted.elevenlabs.voiceId, 'main-voice');
assert.equal(persisted.elevenlabs.spamCallerVoiceId, '', 'a cleared spam-caller voice ID must persist as cleared');
assert.equal(context.process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID, undefined);
console.log('Clearing an ElevenLabs voice ID in Settings persists the clear.');
